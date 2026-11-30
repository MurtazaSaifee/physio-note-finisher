import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { prisma } from "../../src/data/prismaClient.js";
import {
  createVoiceJobStore,
  PrismaVoiceJobStore,
  type VoiceJobRecord,
  type VoiceJobStore,
} from "../../src/domain/voice/voiceJobService.js";
import { runRetentionSweep } from "../../src/workers/retentionWorker.js";

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

function job(clinicId: string, createdAt: string, overrides: Partial<VoiceJobRecord> = {}): VoiceJobRecord {
  const id = randomUUID();
  return {
    jobId: `job-${id}`,
    clinicId,
    patientId: `patient-${id}`,
    uploadId: `upload-${id}`,
    status: "succeeded",
    attempt: 1,
    storageKey: `clinics/${clinicId}/voice/${id}.m4a`,
    transcript: { text: "Knee pain after running." },
    createdAt,
    updatedAt: createdAt,
    stageState: "succeeded",
    ...overrides,
  } as VoiceJobRecord;
}

async function seed(store: VoiceJobStore, records: VoiceJobRecord[]): Promise<void> {
  for (const record of records) {
    await store.save(record);
  }
}

describe("runRetentionSweep (in memory)", () => {
  it("cleans expired jobs in every clinic with each clinic's own period", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const store = createVoiceJobStore();
    const expiredA = job("clinic-a", daysAgo(10));
    const keptA = job("clinic-a", daysAgo(2));
    const expiredB = job("clinic-b", daysAgo(40));
    const keptB = job("clinic-b", daysAgo(10));
    await seed(store, [expiredA, keptA, expiredB, keptB]);
    const deleted: string[] = [];

    const result = await runRetentionSweep({
      store,
      s3DeleteObject: async (key) => {
        deleted.push(key);
      },
      resolveRetentionPeriod: async (clinicId) => (clinicId === "clinic-a" ? "7d" : undefined),
    });

    expect(result).toEqual({ clinicCount: 2, deletedCount: 2 });
    expect(deleted.sort()).toEqual([expiredA.storageKey, expiredB.storageKey].sort());
  });
});

const hasDatabase = Boolean(process.env.DATABASE_URL?.trim());
const createdClinicIds: string[] = [];

afterEach(async () => {
  if (!hasDatabase) return;
  while (createdClinicIds.length > 0) {
    const clinicId = createdClinicIds.pop()!;
    await prisma.voiceJob.deleteMany({ where: { clinicId } });
  }
});

describe.runIf(hasDatabase)("runRetentionSweep (PostgreSQL)", () => {
  it("moves past cleaned jobs, so newer expired audio is deleted too", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const store = new PrismaVoiceJobStore(prisma);
    const clinicId = `retention-${randomUUID()}`;
    createdClinicIds.push(clinicId);

    // Three old jobs already cleaned by an earlier sweep, then one newer
    // expired job that still has its audio. A batch of 2 used to keep
    // re-picking the cleaned ones and never reach the newer job.
    const cleaned = [40, 39, 38].map((days) =>
      job(clinicId, daysAgo(days), { storageKey: undefined, transcript: null }),
    );
    const pending = job(clinicId, daysAgo(35));
    await seed(store, [...cleaned, pending]);

    const candidates = await store.findRetentionCandidates({
      clinicId,
      createdBefore: new Date(daysAgo(30)),
      limit: 2,
    });
    expect(candidates.map((candidate) => candidate.jobId)).toEqual([pending.jobId]);

    const deleted: string[] = [];
    await runRetentionSweep({
      store,
      s3DeleteObject: async (key) => {
        deleted.push(key);
      },
    });

    expect(deleted).toContain(pending.storageKey);
    const after = await store.find(pending.jobId);
    expect(after?.storageKey).toBeUndefined();
    expect(after?.transcript ?? null).toBeNull();
  });
});
