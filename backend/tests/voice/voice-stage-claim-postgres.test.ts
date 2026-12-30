import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "../../src/data/prismaClient.js";
import {
  enqueueTranscriptionJob,
  getVoiceJobStatus,
  PrismaVoiceJobStore,
  retryVoiceJob,
} from "../../src/domain/voice/voiceJobService.js";
import {
  claimVoiceStage,
  failVoiceStageAttempt,
  finishVoiceStage,
  VoiceClaimLostError,
} from "../../src/domain/voice/voiceStageClaim.js";

const hasDatabase = Boolean(process.env.DATABASE_URL?.trim());

// The in-memory store cannot show that the database settles a race, so the
// claim itself is also tested on PostgreSQL.
describe.runIf(hasDatabase)("voice stage claims (PostgreSQL)", () => {
  const clinicId = `claim-clinic-${randomUUID()}`;
  const store = new PrismaVoiceJobStore(prisma);
  let jobId: string;

  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const job = await enqueueTranscriptionJob(store, {
      clinicId,
      patientId: "patient-1",
      uploadId: `upload-${randomUUID()}`,
      stageState: "queued_transcription",
    });
    jobId = job.jobId;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await prisma.voiceJob.deleteMany({ where: { clinicId } });
  });

  async function claim() {
    const claimed = await claimVoiceStage(store, jobId, "transcription");
    claimed?.stopRenewing();
    return claimed;
  }

  async function expireClaim(): Promise<void> {
    await prisma.voiceJob.update({ where: { id: jobId }, data: { claimExpiresAt: new Date(0) } });
  }

  it("gives the stage to exactly one of many simultaneous deliveries", async () => {
    const claims = await Promise.all(Array.from({ length: 8 }, claim));

    const won = claims.filter((candidate) => candidate !== undefined);
    expect(won).toHaveLength(1);
    expect(await store.find(jobId)).toMatchObject({
      status: "processing",
      stageState: "transcribing",
      claimId: won[0]!.id,
      stageAttempts: 1,
    });
  });

  it("lets one retry take over a dead claim and refuses the dead attempt's saves", async () => {
    const dead = (await claim())!;
    expect(await claim()).toBeUndefined();
    await expireClaim();

    const retries = (await Promise.all([claim(), claim()])).filter((c) => c !== undefined);
    expect(retries).toHaveLength(1);
    expect(retries[0]!.attempt).toBe(2);

    await expect(dead.store.save({ ...dead.job, soapDraft: "late" })).rejects.toBeInstanceOf(
      VoiceClaimLostError,
    );
    await failVoiceStageAttempt(dead, "late failure", true);
    await finishVoiceStage(dead);
    expect(await store.find(jobId)).toMatchObject({
      status: "processing",
      claimId: retries[0]!.id,
      stageAttempts: 2,
    });
  });

  it("counts failed attempts, marks the last one failed and starts over on a manual retry", async () => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const current = (await claim())!;
      expect(current.attempt).toBe(attempt);
      await failVoiceStageAttempt(current, "provider is down", attempt === 3);
    }
    expect(await getVoiceJobStatus(store, jobId, clinicId)).toMatchObject({
      status: "failed",
      stageState: "transcription_failed",
      errorMessage: "provider is down",
    });

    await retryVoiceJob(store, jobId, clinicId);
    expect((await claim())!.attempt).toBe(1);
  });
});
