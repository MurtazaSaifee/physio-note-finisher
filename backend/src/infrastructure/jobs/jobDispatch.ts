import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";

import { requireQueueUrl, sendPointerMessage } from "../sqs/sqsQueues.js";

/**
 * How a background job leaves the API. A job is only a pointer (job type and
 * id); the worker reads everything else from the database.
 *
 * - `sqs`: a message on that job's SQS queue, read by the long-running worker
 *   process (src/entry/worker.ts).
 * - `lambda`: an asynchronous invoke of the worker Lambda
 *   (src/lambda/worker.ts). Lambda queues the event, retries it on failure
 *   and sends it to a dead-letter queue when retries run out, so there is no
 *   queue to poll and nothing is billed while idle.
 */

export type JobQueueName = "voice" | "calendar" | "reminder" | "export";

export const JOB_QUEUE_NAMES: readonly JobQueueName[] = [
  "voice",
  "calendar",
  "reminder",
  "export",
];

export type JobPointer = { jobType: string; jobId: string };

export type JobSender = (pointer: JobPointer) => Promise<{ id: string | undefined }>;

/** The event the worker Lambda receives for one job. */
export type WorkerJobEvent = {
  kind: "job";
  queue: JobQueueName;
  jobType: string;
  jobId: string;
};

export type JobDispatchMode = "sqs" | "lambda";

export function parseJobDispatchMode(source: NodeJS.ProcessEnv = process.env): JobDispatchMode {
  const value = source.JOB_DISPATCH?.trim() || "sqs";
  if (value !== "sqs" && value !== "lambda") {
    throw new Error("JOB_DISPATCH must be sqs or lambda");
  }
  return value;
}

export function createSqsJobSender(queueUrl: string | undefined, envName: string): JobSender {
  return (pointer) => sendPointerMessage(requireQueueUrl(queueUrl, envName), pointer);
}

let lambdaClient: LambdaClient | undefined;

function getLambdaClient(): LambdaClient {
  lambdaClient ??= new LambdaClient({});
  return lambdaClient;
}

export function createLambdaJobSender(
  queue: JobQueueName,
  options: {
    functionName?: string | undefined;
    client?: Pick<LambdaClient, "send">;
  } = {},
): JobSender {
  return async (pointer) => {
    const functionName = options.functionName ?? process.env.WORKER_FUNCTION_NAME?.trim();
    if (!functionName) {
      throw new Error("WORKER_FUNCTION_NAME is required when JOB_DISPATCH=lambda");
    }
    if (!pointer.jobType.trim() || !pointer.jobId.trim()) {
      throw new Error("Job pointers need a jobType and a jobId");
    }
    const event: WorkerJobEvent = {
      kind: "job",
      queue,
      jobType: pointer.jobType,
      jobId: pointer.jobId,
    };
    const response = await (options.client ?? getLambdaClient()).send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: "Event",
        Payload: Buffer.from(JSON.stringify(event)),
      }),
    );
    // An accepted async invoke answers 202; anything else means Lambda did
    // not queue the event, and the caller must not report the job as queued.
    if (response.StatusCode !== 202) {
      throw new Error(`Worker invoke was not accepted (status ${response.StatusCode ?? "none"})`);
    }
    return { id: pointer.jobId };
  };
}

export function parseWorkerJobEvent(event: unknown): WorkerJobEvent | undefined {
  if (!event || typeof event !== "object") {
    return undefined;
  }
  const candidate = event as Record<string, unknown>;
  if (
    candidate.kind !== "job" ||
    typeof candidate.queue !== "string" ||
    !JOB_QUEUE_NAMES.includes(candidate.queue as JobQueueName) ||
    typeof candidate.jobType !== "string" ||
    typeof candidate.jobId !== "string" ||
    !candidate.jobType.trim() ||
    !candidate.jobId.trim()
  ) {
    return undefined;
  }
  return {
    kind: "job",
    queue: candidate.queue as JobQueueName,
    jobType: candidate.jobType,
    jobId: candidate.jobId,
  };
}
