import { randomUUID } from "node:crypto";

import { createLogger } from "../../observability/logger.js";
import {
  assertLegalTransition,
  FAILED_STAGE,
  type VoiceClaimPatch,
  type VoiceJobGuard,
  type VoiceJobRecord,
  type VoiceJobStore,
  type VoicePipelineStageState,
} from "./voiceJobService.js";

/**
 * Who may work on a voice stage.
 *
 * A job message can arrive twice, and an attempt can die without running any
 * cleanup (timeout, out of memory). The stage state alone cannot tell "a
 * worker is on it" from "the worker on it is gone", so a worker claims the
 * stage first. The claim is a random id on the job that runs out after 30
 * seconds unless the worker keeps renewing it:
 *
 * - claim still running: the message is a duplicate and is ignored;
 * - claim run out: that worker is dead and this attempt takes over. Lambda
 *   waits a minute before its first retry, so a retry always finds the claim
 *   of the attempt before it run out;
 * - every save checks the claim id, so a worker that stalled and was replaced
 *   cannot overwrite what its replacement did.
 */
const CLAIM_MS = 30_000;
const RENEW_EVERY_MS = 10_000;
const CLAIM_TRIES = 5;

const logger = createLogger({ component: "voiceStageClaim" });

type VoiceStage = {
  queued: VoicePipelineStageState;
  working: VoicePipelineStageState;
  done: VoicePipelineStageState;
  next: VoicePipelineStageState;
};

const STAGES: Record<string, VoiceStage> = {
  transcription: {
    queued: "queued_transcription",
    working: "transcribing",
    done: "transcription_succeeded",
    next: "queued_soap",
  },
  soap: {
    queued: "queued_soap",
    working: "generating_soap",
    done: "soap_succeeded",
    next: "queued_summary",
  },
  summary: {
    queued: "queued_summary",
    working: "generating_summary",
    done: "summary_succeeded",
    next: "succeeded",
  },
};

const STAGE_ORDER: VoicePipelineStageState[] = [
  "created",
  "uploading",
  "uploaded",
  "queued_transcription",
  "transcribing",
  "transcription_succeeded",
  "queued_soap",
  "generating_soap",
  "soap_succeeded",
  "queued_summary",
  "generating_summary",
  "summary_succeeded",
  "succeeded",
];

/** The claim is gone: it ran out and was taken over, or another save erased it. */
export class VoiceClaimLostError extends Error {
  constructor() {
    super("Another attempt has taken over this voice stage");
    this.name = "VoiceClaimLostError";
  }
}

export type VoiceStageClaim = {
  id: string;
  stage: VoiceStage;
  /** The job as claimed. A take-over keeps the state the dead attempt reached. */
  job: VoiceJobRecord;
  /** 1 for the first attempt since the stage was queued. */
  attempt: number;
  /** Use this store for the whole attempt: it refuses to save once the claim is lost. */
  store: VoiceJobStore;
  stopRenewing(): void;
};

/** Saves only while the job still carries this claim. */
class ClaimedVoiceJobStore implements VoiceJobStore {
  constructor(
    private readonly inner: VoiceJobStore,
    private readonly claimId: string,
  ) {}

  async save(record: VoiceJobRecord): Promise<void> {
    if (!(await this.inner.saveIfUnchanged(record, { claimId: this.claimId }))) {
      throw new VoiceClaimLostError();
    }
  }

  find(jobId: string) {
    return this.inner.find(jobId);
  }
  findByClinicId(jobId: string, clinicId: string) {
    return this.inner.findByClinicId(jobId, clinicId);
  }
  findByUploadId(clinicId: string, uploadId: string) {
    return this.inner.findByUploadId(clinicId, uploadId);
  }
  saveIfUnchanged(record: VoiceJobRecord, expected: VoiceJobGuard) {
    return this.inner.saveIfUnchanged(record, expected);
  }
  updateClaim(jobId: string, claimId: string, patch: VoiceClaimPatch) {
    return this.inner.updateClaim(jobId, claimId, patch);
  }
  findAll() {
    return this.inner.findAll();
  }
  findRetentionCandidates(input: { clinicId: string; createdBefore: Date; limit: number }) {
    return this.inner.findRetentionCandidates(input);
  }
  listClinicIds(input: { afterClinicId?: string | undefined; limit: number }) {
    return this.inner.listClinicIds(input);
  }
  clear() {
    return this.inner.clear();
  }
}

/**
 * Claims the stage that `jobName` stands for. Returns undefined when there is
 * nothing to do: the job is finished or failed, the message is stale, or
 * another attempt is working on it. Throws when the message cannot be right
 * (unknown job, or a stage the job has not reached).
 */
export async function claimVoiceStage(
  store: VoiceJobStore,
  jobId: string,
  jobName: string,
): Promise<VoiceStageClaim | undefined> {
  for (let tries = 0; tries < CLAIM_TRIES; tries += 1) {
    const result = await tryToClaim(store, jobId, jobName);
    if (result !== "changed") {
      return result;
    }
    // The job changed between reading and claiming. That is not always a
    // duplicate: the stage before clears its claim at about the moment this
    // one starts. Look again, and decide on what is there now.
  }
  throw new Error(`Voice job kept changing while it was being claimed: ${jobId}`);
}

async function tryToClaim(
  store: VoiceJobStore,
  jobId: string,
  jobName: string,
): Promise<VoiceStageClaim | "changed" | undefined> {
  const job = await store.find(jobId);
  if (!job) {
    throw new Error(`Voice job not found: ${jobId}`);
  }
  if (job.stageState === "succeeded" || job.status === "failed") {
    return undefined;
  }

  const stage = STAGES[jobName];
  if (!stage) {
    logger.warn("voice.worker.unknown_job_name", { jobName, jobId });
    throw new Error(`Unknown job name: ${jobName}`);
  }

  const isQueued = job.stageState === stage.queued;
  // A claim left on the next stage's queue state means this stage finished
  // but died before it confirmed that the next one was started.
  const isOurs =
    job.stageState === stage.working ||
    job.stageState === stage.done ||
    (job.stageState === stage.next && Boolean(job.claimId));

  if (!isQueued && !isOurs) {
    const currentIndex = job.stageState ? STAGE_ORDER.indexOf(job.stageState) : -1;
    if (currentIndex > STAGE_ORDER.indexOf(stage.queued)) {
      logger.info("voice.worker.stale_stage_message_ignored", {
        jobName,
        jobId,
        persistedStage: job.stageState,
        expectedQueuedStage: stage.queued,
      });
      return undefined;
    }
    throw new Error(
      `SQS jobName ${jobName} does not match queued stage ${job.stageState ?? "unknown"}`,
    );
  }

  const isClaimRunning =
    Boolean(job.claimId) && Date.parse(job.claimExpiresAt ?? "") > Date.now();
  if (isOurs && isClaimRunning) {
    logger.info("voice.worker.duplicate_message_ignored", {
      jobName,
      jobId,
      persistedStage: job.stageState,
    });
    return undefined;
  }

  if (isQueued) {
    assertLegalTransition(stage.queued, stage.working);
  }
  const id = randomUUID();
  // A claim on our queue state belongs to the stage before, and so does its count.
  const earlierAttempts = isQueued && job.claimId ? 0 : (job.stageAttempts ?? 0);
  const claimed: VoiceJobRecord = {
    ...job,
    ...(isQueued ? { status: "processing", stageState: stage.working } : {}),
    errorMessage: null,
    claimId: id,
    claimExpiresAt: claimExpiry(),
    stageAttempts: earlierAttempts + 1,
    updatedAt: new Date().toISOString(),
  };
  const won = await store.saveIfUnchanged(claimed, {
    claimId: job.claimId ?? null,
    status: job.status,
    stageState: job.stageState,
  });
  if (!won) {
    return "changed";
  }

  return {
    id,
    stage,
    job: claimed,
    attempt: earlierAttempts + 1,
    store: new ClaimedVoiceJobStore(store, id),
    stopRenewing: keepRenewing(store, jobId, id),
  };
}

function claimExpiry(): string {
  return new Date(Date.now() + CLAIM_MS).toISOString();
}

function keepRenewing(store: VoiceJobStore, jobId: string, claimId: string): () => void {
  const timer = setInterval(() => {
    store.updateClaim(jobId, claimId, { claimExpiresAt: claimExpiry() }).then(
      (held) => {
        if (!held) clearInterval(timer);
      },
      // The claim outlives two missed renewals; the next tick tries again.
      () => logger.warn("voice.worker.claim_renewal_failed", { jobId }),
    );
  }, RENEW_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** The stage is finished and the next one has been started. */
export async function finishVoiceStage(claim: VoiceStageClaim): Promise<void> {
  try {
    // Does nothing when the next stage's worker has already claimed the job.
    await claim.store.updateClaim(claim.job.jobId, claim.id, {
      claimId: null,
      claimExpiresAt: null,
      stageAttempts: 0,
    });
  } catch {
    // Harmless: the claim runs out by itself and does not block the next stage.
    logger.warn("voice.worker.claim_release_failed", { jobId: claim.job.jobId });
  }
}

/**
 * Records a failed attempt. The last one marks the job failed, so the
 * clinician can retry it by hand. Before that, the job goes back to a state
 * the next delivery picks up.
 */
export async function failVoiceStageAttempt(
  claim: VoiceStageClaim,
  reason: string,
  isLastAttempt: boolean,
): Promise<void> {
  const job = await claim.store.find(claim.job.jobId);
  const failedStage = job?.stageState ? FAILED_STAGE[job.stageState] : undefined;
  if (!job || job.claimId !== claim.id || !failedStage) {
    return;
  }

  const released = { claimId: null, claimExpiresAt: null, updatedAt: new Date().toISOString() };
  if (isLastAttempt) {
    await claim.store.save({
      ...job,
      ...released,
      status: "failed",
      stageState: failedStage,
      errorMessage: reason,
    });
  } else if (job.stageState === claim.stage.working) {
    assertLegalTransition(claim.stage.working, claim.stage.queued);
    await claim.store.save({ ...job, ...released, status: "queued", stageState: claim.stage.queued });
  } else {
    // The work is saved; only starting the next stage failed. Ending the
    // claim early lets the retry resume from here.
    await claim.store.updateClaim(job.jobId, claim.id, { claimExpiresAt: released.updatedAt });
  }
}
