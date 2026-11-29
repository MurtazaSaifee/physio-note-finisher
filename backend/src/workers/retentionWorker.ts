import type { VoiceJobStore } from "../domain/voice/voiceJobService.js";
import {
  getExpiredAudioRecords,
  deleteAudioAndTranscript,
  type RetentionPeriod,
} from "../domain/audio/retentionService.js";
import { prisma } from "../data/prismaClient.js";
import { createLogger } from "../observability/logger.js";

const logger = createLogger({ component: "retentionWorker" });

export type RetentionJobResult = {
  deletedCount: number;
  clinicId?: string | undefined;
};

export type RetentionWorker = {
  runRetentionJob(options: {
    clinicId?: string;
    retentionPeriod: RetentionPeriod;
  }): Promise<RetentionJobResult>;
};

const RETENTION_BATCH_SIZE = 100;
const CLINIC_PAGE_SIZE = 100;
const RETENTION_PERIODS = new Set<RetentionPeriod>(["7d", "30d", "90d", "forever"]);

async function* clinicIdPages(store: VoiceJobStore): AsyncGenerator<string[]> {
  let afterClinicId: string | undefined;
  for (;;) {
    const page = await store.listClinicIds({ afterClinicId, limit: CLINIC_PAGE_SIZE });
    if (page.length === 0) {
      return;
    }
    yield page;
    afterClinicId = page[page.length - 1];
  }
}

async function getAllClinicIds(store: VoiceJobStore): Promise<string[]> {
  const ids: string[] = [];
  for await (const page of clinicIdPages(store)) {
    ids.push(...page);
  }
  return ids;
}

/** A clinic's retention period is its first clinician's setting. */
export async function resolveClinicRetentionPeriod(
  clinicId: string,
): Promise<RetentionPeriod | undefined> {
  const clinician = await prisma.user.findFirst({
    where: { clinicId },
    orderBy: { createdAt: "asc" },
    select: { audioRetentionPeriod: true },
  });
  const period = clinician?.audioRetentionPeriod as RetentionPeriod | undefined;
  return period && RETENTION_PERIODS.has(period) ? period : undefined;
}

export type RetentionSweepOptions = {
  store: VoiceJobStore;
  s3DeleteObject?: ((keyOrUrl: string) => Promise<void>) | undefined;
  resolveRetentionPeriod?: ((clinicId: string) => Promise<RetentionPeriod | undefined>) | undefined;
  /** Caps the work per clinic in one sweep; the next sweep continues. */
  maxBatchesPerClinic?: number;
};

/**
 * Deletes expired audio, transcripts and drafts across all clinics, a page
 * of clinics and a batch of jobs at a time, so memory and run time stay
 * bounded however much data there is. Used by the in-process scheduler and
 * by the scheduled worker Lambda.
 */
export async function runRetentionSweep(
  options: RetentionSweepOptions,
): Promise<{ clinicCount: number; deletedCount: number }> {
  const worker = registerRetentionWorker(options.store, options.s3DeleteObject);
  const maxBatches = options.maxBatchesPerClinic ?? 10;
  let clinicCount = 0;
  let deletedCount = 0;

  for await (const page of clinicIdPages(options.store)) {
    for (const clinicId of page) {
      clinicCount += 1;
      const retentionPeriod = (await options.resolveRetentionPeriod?.(clinicId)) ?? "30d";
      for (let batch = 0; batch < maxBatches; batch += 1) {
        const result = await worker.runRetentionJob({ clinicId, retentionPeriod });
        deletedCount += result.deletedCount;
        if (result.deletedCount < RETENTION_BATCH_SIZE) {
          break;
        }
      }
    }
  }

  logger.info("retention.sweep_completed", { clinicCount, deletedCount });
  return { clinicCount, deletedCount };
}

export function registerRetentionWorker(
  store: VoiceJobStore,
  s3DeleteObject?: (keyOrUrl: string) => Promise<void>,
): RetentionWorker {
  return {
    async runRetentionJob({ clinicId, retentionPeriod }) {
      if (retentionPeriod === "forever") {
        return { deletedCount: 0, clinicId };
      }

      const clinicIds = clinicId ? [clinicId] : await getAllClinicIds(store);
      let totalDeleted = 0;

      for (const targetClinicId of clinicIds) {
        const expired = await getExpiredAudioRecords({
          clinicId: targetClinicId,
          retentionPeriod,
          batchSize: RETENTION_BATCH_SIZE,
          store,
        });

        let clinicDeleted = 0;
        for (const job of expired) {
          const deleteArgs: {
            jobId: string;
            clinicId: string;
            store: VoiceJobStore;
            s3DeleteObject?(keyOrUrl: string): Promise<void>;
          } = {
            jobId: job.jobId,
            clinicId: targetClinicId,
            store,
          };
          if (s3DeleteObject) {
            deleteArgs.s3DeleteObject = s3DeleteObject;
          }
          const result = await deleteAudioAndTranscript(deleteArgs);
          if (result.success) {
            totalDeleted++;
            clinicDeleted++;
          }
        }

        if (clinicDeleted > 0) {
          logger.info("retention.batch_completed", {
            clinicId: targetClinicId,
            deletedCount: clinicDeleted,
          });
        }
      }

      return { deletedCount: totalDeleted, clinicId };
    },
  };
}
