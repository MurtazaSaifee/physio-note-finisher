import { GetFunctionConfigurationCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { GetQueueAttributesCommand } from "@aws-sdk/client-sqs";
import type { FastifyInstance } from "fastify";
import { promises as fs } from "node:fs";
import path from "node:path";

import { parseAppEnv } from "../../config/env.js";
import { prisma } from "../../data/prismaClient.js";
import { parseJobDispatchMode } from "../../infrastructure/jobs/jobDispatch.js";
import { getSqsClient } from "../../infrastructure/sqs/sqsClient.js";

let healthLambdaClient: LambdaClient | undefined;

function getHealthLambdaClient(): LambdaClient {
  healthLambdaClient ??= new LambdaClient({});
  return healthLambdaClient;
}

type HealthComponent = "db" | "queue" | "storage";

/**
 * The deep checks need no login, and each one touches the database, the
 * worker Lambda or S3. Caching each result briefly means a bot calling them
 * in a loop costs one real check per component every CHECK_CACHE_MS per
 * Lambda copy, not one per request.
 */
const CHECK_CACHE_MS = 30_000;
const checkCache = new Map<HealthComponent, { ok: boolean; atMs: number }>();

async function cachedCheck(component: HealthComponent, check: () => Promise<void>): Promise<boolean> {
  const cached = checkCache.get(component);
  const cacheEnabled = process.env.NODE_ENV !== "test";
  if (cacheEnabled && cached && Date.now() - cached.atMs < CHECK_CACHE_MS) {
    return cached.ok;
  }
  let ok = true;
  try {
    await check();
  } catch {
    ok = false;
  }
  checkCache.set(component, { ok, atMs: Date.now() });
  return ok;
}

/** Tests run checks back to back with different set-ups. */
export function resetHealthCheckCache(): void {
  checkCache.clear();
}

let healthS3Client: { region: string; client: S3Client } | undefined;

function getHealthS3Client(region: string): S3Client {
  if (healthS3Client?.region !== region) {
    healthS3Client = { region, client: new S3Client({ region }) };
  }
  return healthS3Client.client;
}

function ok(component: HealthComponent, requestId: string): Record<string, string> {
  return { status: "ok", component, requestId };
}

function failed(component: HealthComponent, requestId: string): Record<string, string> {
  return { status: "error", component, requestId };
}

function configuredQueues(): string[] {
  return [
    process.env.SQS_VOICE_QUEUE_URL,
    process.env.SQS_CALENDAR_QUEUE_URL,
    process.env.SQS_REMINDER_QUEUE_URL,
    process.env.SQS_EXPORT_QUEUE_URL,
  ].filter((value): value is string => Boolean(value?.trim()));
}

async function checkLocalStorage(): Promise<void> {
  const baseDir = process.env.LOCAL_STORAGE_DIR || path.join(process.cwd(), "tmp", "uploads");
  await fs.mkdir(baseDir, { recursive: true });
  await fs.access(baseDir);
}

export function registerHealthRoutes(app: FastifyInstance): void {
  app.get("/health", async () => ({ status: "ok" }));

  app.get("/health/db", async (request, reply) => {
    const healthy = await cachedCheck("db", async () => {
      await prisma.$queryRawUnsafe("SELECT 1");
    });
    return healthy ? ok("db", request.id) : reply.code(503).send(failed("db", request.id));
  });

  app.get("/health/queue", async (request, reply) => {
    const healthy = await cachedCheck("queue", checkQueue);
    return healthy ? ok("queue", request.id) : reply.code(503).send(failed("queue", request.id));
  });

  app.get("/health/storage", async (request, reply) => {
    const healthy = await cachedCheck("storage", checkStorage);
    return healthy ? ok("storage", request.id) : reply.code(503).send(failed("storage", request.id));
  });
}

async function checkQueue(): Promise<void> {
  if (parseAppEnv() === "local") {
    return;
  }

  if (parseJobDispatchMode() === "lambda") {
    // Jobs go to the worker Lambda; check that it exists and is active.
    const functionName = process.env.WORKER_FUNCTION_NAME?.trim();
    if (!functionName) {
      throw new Error("WORKER_FUNCTION_NAME is not set");
    }
    const worker = await getHealthLambdaClient().send(
      new GetFunctionConfigurationCommand({ FunctionName: functionName }),
    );
    if (worker.State !== "Active") {
      throw new Error("Worker function is not active");
    }
    return;
  }

  const queues = configuredQueues();
  if (queues.length === 0) {
    throw new Error("No queues configured");
  }
  const client = getSqsClient();
  await Promise.all(
    queues.map((queueUrl) =>
      client.send(
        new GetQueueAttributesCommand({
          QueueUrl: queueUrl,
          AttributeNames: ["QueueArn"],
        }),
      ),
    ),
  );
}

async function checkStorage(): Promise<void> {
  if (parseAppEnv() === "local" && !process.env.S3_BUCKET) {
    await checkLocalStorage();
    return;
  }

  const bucket = process.env.S3_BUCKET;
  const region = process.env.S3_REGION;
  if (!bucket || !region) {
    throw new Error("Storage not configured");
  }

  await getHealthS3Client(region).send(new HeadBucketCommand({ Bucket: bucket }));
}
