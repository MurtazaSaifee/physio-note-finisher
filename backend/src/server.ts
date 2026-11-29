import { randomUUID } from "node:crypto";

import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from "fastify";

import { createLogger } from "./observability/logger.js";

import {
  createInMemoryAuthRepository,
  registerAuthRoutes,
} from "./api/routes/auth.js";
import type { AuthRepository } from "./domain/auth/authRepository.js";
import { PrismaAuthRepository } from "./domain/auth/prismaAuthRepository.js";
import { registerAppointmentRoutes } from "./api/routes/appointments.js";
import { registerDashboardRoutes } from "./api/routes/dashboard.js";
import { registerNoteRoutes } from "./api/routes/notes.js";
import { registerPatientRoutes } from "./api/routes/patients.js";
import { registerSessionRoutes } from "./api/routes/sessions.js";
import { registerUserRoutes } from "./api/routes/users.js";
import { registerVoiceRoutes } from "./api/routes/voice.js";
import { registerVoiceJobRoutes } from "./api/routes/voiceJobs.js";
import {
  createDispatchingStageQueue,
  createInMemoryStageQueue,
  createLocalStageQueue,
  createSqsStageQueue,
  type StageQueue,
} from "./workers/voiceWorker.js";
import {
  createDispatchingGoogleCalendarQueue,
  createInMemoryGoogleCalendarQueue,
  createSqsGoogleCalendarQueue,
  type GoogleCalendarQueue,
} from "./domain/google-calendar/googleCalendarQueue.js";
import { registerTranscriptRoutes } from "./api/routes/transcripts.js";
import { registerSoapGenerationRoutes } from "./api/routes/soapGeneration.js";
import { registerPatientSummaryRoutes } from "./api/routes/patientSummary.js";
import { registerGoogleCalendarRoutes } from "./api/routes/googleCalendar.js";
import { registerGoogleCalendarWebhookRoutes } from "./api/routes/webhooks/googleCalendar.js";
import { registerNotificationPreferenceRoutes } from "./api/routes/notificationPreferences.js";
import { registerDevicePushTokenRoutes } from "./api/routes/devicePushTokens.js";
import { registerExportRoutes } from "./api/routes/exports.js";
import { registerAuditRoutes } from "./api/routes/audit.js";
import { registerHealthRoutes } from "./api/routes/health.js";
import { registerStorageRoutes } from "./api/routes/storage.js";
import { isLocalStorageMode } from "./infrastructure/s3/s3Client.js";
import { createVoiceJobStore, PrismaVoiceJobStore } from "./domain/voice/voiceJobService.js";
import type { VoiceProviders } from "./domain/voice/providers/providerRegistry.js";
import { createLocalVoiceProviders } from "./domain/voice/providers/localVoiceProviders.js";
import {
  ProviderError,
  providerErrorResponse,
} from "./domain/voice/providers/providerErrors.js";
import { prisma } from "./data/prismaClient.js";
import {
  InMemoryUsageStore,
  PrismaUsageStore,
  setUsageStore,
} from "./domain/limits/usageLimits.js";
import { type ExportQueue } from "./domain/exports/exportRecordService.js";
import { createLocalExportQueue } from "./workers/exportWorker.js";
import { assertRuntimeEnvConsistency, parseAppEnv, parseSignupPolicy } from "./config/env.js";
import {
  setLocalGoogleCalendarMode,
} from "./domain/google-calendar/googleCalendarRuntime.js";
import { resetLocalGoogleCalendarConnections } from "./domain/google-calendar/googleCalendarLocalStore.js";
import { createDispatchingExportQueue, createSqsExportQueue } from "./workers/exportWorker.js";
import {
  createLambdaJobSender,
  parseJobDispatchMode,
} from "./infrastructure/jobs/jobDispatch.js";

const serverLogger = createLogger({ component: "server" });

/**
 * Never echo internal error text (database errors, provider messages) to
 * clients. 4xx errors raised by Fastify itself (bad JSON, body too large) keep
 * their safe built-in message; AI provider failures get a clear 502/503;
 * everything else becomes a generic 500.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error: FastifyError, request, reply) => {
    if (error instanceof ProviderError) {
      const response = providerErrorResponse(error);
      serverLogger.error("http.ai_provider_failed", {
        requestId: request.id,
        method: request.method,
        route: request.routeOptions?.url,
        errorClass: error.name,
        errorCode: error.code,
        providerRequestId: error.requestId,
        isRetryable: error.isRetryable,
      });
      return reply.code(response.statusCode).send(response.body);
    }
    const statusCode =
      typeof error.statusCode === "number" && error.statusCode >= 400 ? error.statusCode : 500;
    if (statusCode >= 500) {
      serverLogger.error("http.unhandled_error", {
        requestId: request.id,
        method: request.method,
        route: request.routeOptions?.url,
        errorClass: error.name,
        errorCode: error.code,
      });
      return reply.code(500).send({ error: "Internal Server Error" });
    }
    return reply.code(statusCode).send({ error: error.message });
  });
}

type BuildServerOptions = {
  repository?: AuthRepository;
  nodeEnv?: string;
  queue?: StageQueue;
  googleCalendarQueue?: GoogleCalendarQueue;
  exportQueue?: ExportQueue;
  voiceProviders?: VoiceProviders | undefined;
  /**
   * Decides whether a request arrived over HTTPS. Defaults to Fastify's
   * `request.protocol`. On Lambda, API Gateway ends TLS and passes the
   * scheme in `x-forwarded-proto`, while `request.ip` must stay the
   * gateway-reported source IP, so trusting proxy headers wholesale is wrong.
   */
  isSecureRequest?: (request: FastifyRequest) => boolean;
};

function defaultIsSecureRequest(request: FastifyRequest): boolean {
  return request.protocol === "https";
}

/**
 * Headers on every response. The API is for the app, not a browser, but
 * patient data must never be kept by a cache, and these cost nothing:
 *   no-store   no cache (phone, proxy) keeps a copy of a response
 *   nosniff    a browser never guesses a different content type
 *   HSTS       a browser that has seen the API once only uses HTTPS
 * A route that sets its own cache-control (audio playback) keeps it.
 */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook("onSend", async (_request, reply, payload) => {
    if (!reply.hasHeader("cache-control")) {
      reply.header("cache-control", "no-store");
    }
    reply.header("x-content-type-options", "nosniff");
    reply.header("strict-transport-security", "max-age=31536000");
    return payload;
  });
}

export async function buildServer(
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: process.env.TRUST_PROXY === "true",
    // Random ids, so a response does not reveal how many requests this
    // server copy has handled ("req-2").
    genReqId: () => randomUUID(),
  });
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const appEnv = parseAppEnv();
  assertRuntimeEnvConsistency({ ...process.env, NODE_ENV: nodeEnv, APP_ENV: appEnv });
  // Fail fast on a malformed sign-up allowlist instead of at the first sign-up.
  parseSignupPolicy();
  const localRuntime = appEnv === "local" && nodeEnv !== "production" && nodeEnv !== "staging";
  const persistentRuntime = nodeEnv === "production" || nodeEnv === "staging";
  if (appEnv !== "local" && !persistentRuntime) {
    throw new Error(
      "APP_ENV staging/production requires NODE_ENV staging or production.",
    );
  }
  registerErrorHandler(app);
  registerSecurityHeaders(app);
  // Fastify's default names the framework and echoes the path.
  app.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ error: "Not Found" }));

  // Quotas and abuse limits must count across every Lambda copy, so deployed
  // runtimes keep them in the database.
  setUsageStore(persistentRuntime ? new PrismaUsageStore() : new InMemoryUsageStore());

  const authRepository =
    options.repository ??
    (persistentRuntime
      ? new PrismaAuthRepository()
      : createInMemoryAuthRepository());
  app.decorate("authRepository", authRepository);

  setLocalGoogleCalendarMode(localRuntime);
  app.addHook("onClose", async () => {
    setLocalGoogleCalendarMode(false);
    resetLocalGoogleCalendarConnections();
  });

  const isSecureRequest = options.isSecureRequest ?? defaultIsSecureRequest;
  app.addHook("onRequest", async (request, reply) => {
    if (persistentRuntime && !isSecureRequest(request)) {
      await reply.code(403).send({ error: "HTTPS required" });
      return;
    }
  });

  const voiceJobStore =
    persistentRuntime && process.env.DATABASE_URL?.trim()
    ? new PrismaVoiceJobStore(prisma)
    : createVoiceJobStore();

  const voiceProviders = localRuntime
    ? createLocalVoiceProviders()
    : options.voiceProviders;

  registerHealthRoutes(app);
  registerAuthRoutes(app, authRepository);
  registerUserRoutes(app, authRepository);
  registerPatientRoutes(app);
  registerSessionRoutes(app);
  registerDashboardRoutes(app);
  const dispatchMode = persistentRuntime ? parseJobDispatchMode() : "sqs";
  const lambdaDispatch = dispatchMode === "lambda";
  const queue =
    options.queue ??
    (persistentRuntime
      ? lambdaDispatch
        ? createDispatchingStageQueue(createLambdaJobSender("voice"))
        : createSqsStageQueue()
      : localRuntime
        ? createLocalStageQueue({
            store: voiceJobStore,
            voiceProviders,
          })
        : createInMemoryStageQueue());

  registerNoteRoutes(app);
  registerAppointmentRoutes(app);
  registerVoiceRoutes(app, queue, voiceJobStore);
  registerVoiceJobRoutes(app, queue, voiceJobStore);
  registerTranscriptRoutes(app, voiceJobStore);
  registerSoapGenerationRoutes(app, voiceProviders?.clinicalNoteProvider);
  registerPatientSummaryRoutes(app, voiceProviders?.patientSummaryProvider);
  registerGoogleCalendarRoutes(app);

  const googleCalendarQueue =
    options.googleCalendarQueue ??
    (persistentRuntime
      ? lambdaDispatch
        ? createDispatchingGoogleCalendarQueue(createLambdaJobSender("calendar"))
        : createSqsGoogleCalendarQueue()
      : createInMemoryGoogleCalendarQueue());
  // Google calls this webhook without a login. Until Google Calendar sync is
  // configured, there is nothing for it to do, so it is not exposed.
  if (localRuntime || process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim()) {
    registerGoogleCalendarWebhookRoutes(app, googleCalendarQueue);
  }

  const exportQueue =
    options.exportQueue ??
    (persistentRuntime
      ? lambdaDispatch
        ? createDispatchingExportQueue(createLambdaJobSender("export"))
        : createSqsExportQueue()
      : localRuntime
        ? createLocalExportQueue()
        : undefined);

  registerNotificationPreferenceRoutes(app);
  registerDevicePushTokenRoutes(app);
  registerExportRoutes(app, exportQueue);
  registerAuditRoutes(app);
  if (isLocalStorageMode()) {
    registerStorageRoutes(app);
  }

  await app.ready();
  return app;
}
