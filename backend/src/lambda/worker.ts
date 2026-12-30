import { parseWorkerJobEvent } from "../infrastructure/jobs/jobDispatch.js";
import { createLogger } from "../observability/logger.js";
import { once, prepareLambdaRuntime } from "./runtime.js";

/**
 * Worker Lambda. Two kinds of event arrive here:
 *
 * - `{ kind: "job", queue, jobType, jobId }`: an async invoke from the API
 *   (or from this function, for the next voice stage). Throwing makes Lambda
 *   retry the event and, once retries run out, send it to the dead-letter
 *   queue.
 * - `{ kind: "schedule", task }`: from EventBridge Scheduler, for the
 *   retention sweep and reminder dispatch that the long-running worker ran
 *   on timers.
 *
 * Every job handler re-reads the job and skips work that is already done, so
 * a duplicated event is harmless. A handler that resolves ends the event's
 * retries, so it must throw whenever the job still needs another attempt.
 */

const logger = createLogger({ component: "lambdaWorker" });

export type WorkerScheduleEvent = { kind: "schedule"; task: "retention" | "reminders" };

/** One function per job queue and scheduled task. */
export type WorkerDeps = {
  processVoice(jobType: string, jobId: string): Promise<void>;
  processExport(jobType: string, jobId: string): Promise<void>;
  processCalendar(jobType: string, jobId: string): Promise<void>;
  processReminder(jobType: string, jobId: string): Promise<void>;
  runRetention(): Promise<unknown>;
  runReminders(): Promise<void>;
};

function parseScheduleEvent(event: unknown): WorkerScheduleEvent | undefined {
  if (!event || typeof event !== "object") {
    return undefined;
  }
  const candidate = event as Record<string, unknown>;
  if (
    candidate.kind === "schedule" &&
    (candidate.task === "retention" || candidate.task === "reminders")
  ) {
    return { kind: "schedule", task: candidate.task };
  }
  return undefined;
}

export function createWorkerHandler(getDeps: () => Promise<WorkerDeps>) {
  return async (event: unknown): Promise<{ ok: true }> => {
    const deps = await getDeps();

    const job = parseWorkerJobEvent(event);
    if (job) {
      logger.info("worker.job_received", { queue: job.queue, jobType: job.jobType, jobId: job.jobId });
      switch (job.queue) {
        case "voice":
          await deps.processVoice(job.jobType, job.jobId);
          break;
        case "export":
          await deps.processExport(job.jobType, job.jobId);
          break;
        case "calendar":
          await deps.processCalendar(job.jobType, job.jobId);
          break;
        case "reminder":
          await deps.processReminder(job.jobType, job.jobId);
          break;
      }
      return { ok: true };
    }

    const schedule = parseScheduleEvent(event);
    if (schedule) {
      logger.info("worker.schedule_received", { task: schedule.task });
      if (schedule.task === "retention") {
        await deps.runRetention();
      } else {
        await deps.runReminders();
      }
      return { ok: true };
    }

    // Not retryable: send it straight to the dead-letter queue via the error.
    logger.error("worker.unknown_event", { errorClass: "UnknownWorkerEvent" });
    throw new Error("Unknown worker event");
  };
}

async function loadDeployedDeps(): Promise<WorkerDeps> {
  await prepareLambdaRuntime();
  const [
    { prisma },
    { deleteObject },
    { LAMBDA_JOB_ATTEMPTS, PrismaVoiceJobStore },
    { resolveVoiceProviders },
    { createLambdaJobSender },
    voiceWorker,
    { processExportPointer },
    { processGoogleCalendarJob },
    { processReminderJob, REMINDER_DISPATCH_JOB },
    { runRetentionSweep, resolveClinicRetentionPeriod },
    { PrismaUsageStore },
  ] = await Promise.all([
    import("../data/prismaClient.js"),
    import("../infrastructure/s3/s3Client.js"),
    import("../domain/voice/voiceJobService.js"),
    import("../domain/voice/providers/providerRegistry.js"),
    import("../infrastructure/jobs/jobDispatch.js"),
    import("../workers/voiceWorker.js"),
    import("../workers/exportWorker.js"),
    import("../workers/googleCalendarWorker.js"),
    import("../workers/reminderWorker.js"),
    import("../workers/retentionWorker.js"),
    import("../domain/limits/usageLimits.js"),
  ]);

  const voiceProviders = resolveVoiceProviders();
  if (
    !voiceProviders?.sttProvider ||
    !voiceProviders.clinicalNoteProvider ||
    !voiceProviders.patientSummaryProvider
  ) {
    throw new Error("Voice providers are required for the worker Lambda");
  }
  const store = new PrismaVoiceJobStore(prisma);
  // Each voice stage is its own invoke, so each gets its own timeout and
  // retries, and a slow transcription cannot eat the SOAP stage's time.
  const nextStageQueue = voiceWorker.createDispatchingStageQueue(createLambdaJobSender("voice"));

  return {
    processVoice: (jobType, jobId) =>
      voiceWorker.processVoicePipelineJob(
        jobType,
        jobId,
        store,
        voiceProviders.sttProvider,
        voiceProviders.clinicalNoteProvider,
        voiceProviders.patientSummaryProvider,
        nextStageQueue,
        { maxAttempts: LAMBDA_JOB_ATTEMPTS },
      ),
    processExport: processExportPointer,
    processCalendar: processGoogleCalendarJob,
    processReminder: processReminderJob,
    runRetention: async () => {
      await runRetentionSweep({
        store,
        s3DeleteObject: deleteObject,
        resolveRetentionPeriod: resolveClinicRetentionPeriod,
      });
      // Quota and abuse counters only matter inside their window.
      const deleted = await new PrismaUsageStore().deleteExpired(new Date());
      logger.info("worker.usage_counters_swept", { deleted });
    },
    runReminders: () => processReminderJob(REMINDER_DISPATCH_JOB, "scheduled"),
  };
}

export const handler = createWorkerHandler(once(loadDeployedDeps));
