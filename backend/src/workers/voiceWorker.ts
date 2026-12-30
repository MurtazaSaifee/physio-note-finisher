import {
  advanceToNextPipelineStage,
  createVoiceJobStore,
  type VoiceJobRecord,
  type VoiceJobStore,
  type VoicePipelineStageState,
} from "../domain/voice/voiceJobService.js";
import {
  claimVoiceStage,
  failVoiceStageAttempt,
  finishVoiceStage,
  VoiceClaimLostError,
} from "../domain/voice/voiceStageClaim.js";
import type { VoiceProviders } from "../domain/voice/providers/providerRegistry.js";
import { failTranscription, runTranscription } from "../domain/voice/transcriptionService.js";
import { runSoapGeneration } from "../domain/voice/soapGenerationService.js";
import { runSummaryGeneration } from "../domain/voice/patientSummaryService.js";
import type {
  ClinicalNoteProvider,
  PatientSummaryProvider,
  SttProvider,
} from "../domain/voice/providers/providerTypes.js";
import { ProviderError } from "../domain/voice/providers/providerErrors.js";
import { createSqsJobSender, type JobSender } from "../infrastructure/jobs/jobDispatch.js";
import { VOICE_QUEUE } from "../infrastructure/sqs/sqsQueues.js";
import { createLogger } from "../observability/logger.js";

const logger = createLogger({ component: "voiceWorker" });

/** The job that starts the next stage, once a job has been queued for it. */
const NEXT_STAGE_JOB: Partial<Record<VoicePipelineStageState, string>> = {
  queued_soap: "soap",
  queued_summary: "summary",
};

export type StageQueue = {
  add(
    name: string,
    data: unknown,
    opts?: {
      attempts?: number;
      backoff?: { type: "exponential" | "fixed"; delay: number };
      jobId?: string;
    },
  ): Promise<{ id: string }>;
};

function getStageJobId(data: unknown, fallback?: string): string {
  if (
    data &&
    typeof data === "object" &&
    "jobId" in data &&
    typeof data.jobId === "string" &&
    data.jobId.trim()
  ) {
    return data.jobId;
  }
  if (fallback?.trim()) {
    return fallback;
  }
  throw new Error("jobId is required for SQS stage queue messages");
}

/** A stage queue that hands each stage to `send` (SQS or the worker Lambda). */
export function createDispatchingStageQueue(send: JobSender): StageQueue {
  return {
    async add(name, data, opts) {
      const jobId = getStageJobId(data, opts?.jobId);
      const result = await send({ jobType: name, jobId });
      return { id: result.id ?? jobId };
    },
  };
}

export function createSqsStageQueue(queueUrl = VOICE_QUEUE): StageQueue {
  return createDispatchingStageQueue(createSqsJobSender(queueUrl, "SQS_VOICE_QUEUE_URL"));
}

export function createInMemoryStageQueue(): StageQueue {
  return {
    async add(_name, _data, opts) {
      return { id: opts?.jobId ?? "mock-job-id" };
    },
  };
}

export function createLocalStageQueue(input: {
  store: VoiceJobStore;
  voiceProviders: VoiceProviders | undefined;
}): StageQueue {
  const queue: StageQueue = {
    async add(name, data, opts) {
      const jobId = getStageJobId(data, opts?.jobId);
      try {
        await processVoicePipelineJob(
          name,
          jobId,
          input.store,
          input.voiceProviders?.sttProvider,
          input.voiceProviders?.clinicalNoteProvider,
          input.voiceProviders?.patientSummaryProvider,
          queue,
        );
      } catch {
        logger.error("voice.local_queue.job_failed", {
          jobName: name,
          jobId,
          errorCode: "voice_pipeline_job_failed",
          errorClass: "VoicePipelineFailure",
        });
      }
      return { id: opts?.jobId ?? jobId };
    },
  };

  return queue;
}

export type VoiceWorker = {
  completeTranscriptionStage(
    jobId: string,
    clinicId: string,
    sttProvider?: SttProvider,
  ): Promise<VoiceJobRecord>;
  completeSoapStage(
    jobId: string,
    clinicId: string,
    provider?: ClinicalNoteProvider,
  ): Promise<VoiceJobRecord>;
  completeSummaryStage(
    jobId: string,
    clinicId: string,
    provider?: PatientSummaryProvider,
  ): Promise<VoiceJobRecord>;
  failJob(jobId: string, clinicId: string, reason: string): Promise<void>;
};

export function registerVoiceWorker(
  store: VoiceJobStore = createVoiceJobStore(),
): VoiceWorker {
  return {
    completeTranscriptionStage: (jobId, clinicId, sttProvider) =>
      runTranscription(store, jobId, clinicId, sttProvider),
    completeSoapStage: (jobId, clinicId, provider) =>
      runSoapGeneration(store, jobId, clinicId, provider),
    completeSummaryStage: (jobId, clinicId, provider) =>
      runSummaryGeneration(store, jobId, clinicId, provider),
    async failJob(jobId, clinicId, reason) {
      await failTranscription(store, jobId, clinicId, reason);
    },
  };
}

/**
 * Runs one stage of a voice job. Resolving tells the caller the message is
 * dealt with; throwing asks for another delivery.
 *
 * `maxAttempts` is how many deliveries the caller gives a message that keeps
 * throwing. Until the last one a failed attempt puts the stage back in its
 * queue; the last one marks the job failed. The default marks it failed at
 * once: right for the inline local queue, and what the SQS poller still does.
 */
export async function processVoicePipelineJob(
  jobName: string,
  jobId: string,
  store: VoiceJobStore,
  sttProvider?: SttProvider,
  clinicalNoteProvider?: ClinicalNoteProvider,
  patientSummaryProvider?: PatientSummaryProvider,
  stageQueue?: StageQueue,
  { maxAttempts = 1 }: { maxAttempts?: number } = {},
): Promise<void> {
  const claim = await claimVoiceStage(store, jobId, jobName);
  if (!claim) {
    return;
  }

  const { stage, attempt } = claim;
  const { clinicId, uploadId } = claim.job;
  const voiceWorker = registerVoiceWorker(claim.store);

  logger.info("voice.worker.job_started", {
    jobName,
    jobId,
    clinicId,
    uploadId,
    attempt,
    stageState: claim.job.stageState,
  });

  try {
    let job = claim.job;
    // An attempt that takes over from a dead one skips what that one finished.
    if (job.stageState === stage.working) {
      switch (jobName) {
        case "transcription":
          job = await voiceWorker.completeTranscriptionStage(jobId, clinicId, sttProvider);
          break;
        case "soap":
          job = await voiceWorker.completeSoapStage(jobId, clinicId, clinicalNoteProvider);
          break;
        case "summary":
          job = await voiceWorker.completeSummaryStage(jobId, clinicId, patientSummaryProvider);
          break;
      }
      if (job.status === "failed") {
        // Refused for good (too long, no audio): another try cannot help.
        logger.warn("voice.worker.job_refused", { jobName, jobId, clinicId });
        return;
      }
    }
    if (job.stageState === stage.done) {
      job = await advanceToNextPipelineStage(claim.store, jobId, clinicId);
    }

    const nextJob = job.stageState ? NEXT_STAGE_JOB[job.stageState] : undefined;
    if (nextJob) {
      await (stageQueue ?? createSqsStageQueue()).add(
        nextJob,
        { jobId, clinicId, uploadId },
        {
          attempts: 3,
          backoff: { type: "exponential", delay: 1000 },
          jobId: `${jobId}-${nextJob}`,
        },
      );
    }
    await finishVoiceStage(claim);

    logger.info("voice.worker.job_completed", { jobName, jobId, clinicId });
  } catch (error) {
    if (error instanceof VoiceClaimLostError) {
      // Nothing to record: this attempt no longer owns the job. The next
      // delivery ignores the job if another attempt has it, or picks it up.
      logger.warn("voice.worker.claim_lost", { jobName, jobId, clinicId, attempt });
      throw error;
    }
    const reason = error instanceof ProviderError && [
      "spokenly_cli_exec_failed",
      "spokenly_cli_output_invalid",
      "spokenly_cli_stderr",
    ].includes(error.code)
      ? "Spokenly transcription failed"
      : error instanceof ProviderError
        ? "Voice provider request failed"
        : "Voice pipeline job failed";
    const errorCode =
      error instanceof ProviderError ? "voice_provider_request_failed" : "voice_pipeline_job_failed";
    const isLastAttempt = attempt >= maxAttempts;
    logger.error("voice.worker.job_failed", {
      jobName,
      jobId,
      clinicId,
      attempt,
      isLastAttempt,
      errorCode,
      errorClass: error instanceof ProviderError ? "ProviderFailure" : "VoicePipelineFailure",
      isRetryable: error instanceof ProviderError ? error.isRetryable : undefined,
    });
    try {
      await failVoiceStageAttempt(claim, reason, isLastAttempt);
    } catch {
      // The claim runs out by itself; the original error still has to be thrown.
      logger.error("voice.worker.failure_not_recorded", { jobName, jobId, clinicId });
    }
    throw error;
  } finally {
    claim.stopRenewing();
  }
}
