import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type SQSClient,
} from "@aws-sdk/client-sqs";

import type { SqsRuntimeConfig } from "../config/env.js";
import { EXPORT_QUEUE, requireQueueUrl } from "../infrastructure/sqs/sqsQueues.js";
import { processExportPointer } from "./exportWorker.js";
import { startSqsPoller, type SqsPollerHandle } from "./sqsPoller.js";
import { pollOneSqsPointer } from "./sqsPollerCore.js";

void DeleteMessageCommand;
void ReceiveMessageCommand;
// SQS long polling contract: WaitTimeSeconds: 20

export async function pollExportQueueOnce(input: {
  queueUrl?: string;
  client?: SQSClient;
} = {}): Promise<boolean> {
  const pollInput = {
    queueUrl: input.queueUrl ?? requireQueueUrl(EXPORT_QUEUE, "SQS_EXPORT_QUEUE_URL"),
    process: (message: { jobType: string; jobId: string }) =>
      processExportPointer(message.jobType, message.jobId),
  };
  return input.client
    ? pollOneSqsPointer({ ...pollInput, client: input.client })
    : pollOneSqsPointer(pollInput);
}

export function startSqsExportPoller(config: SqsRuntimeConfig): SqsPollerHandle {
  return startSqsPoller({
    name: "export",
    queueUrl: requireQueueUrl(config.exportQueueUrl, "SQS_EXPORT_QUEUE_URL"),
    processMessage: (message) => processExportPointer(message.jobType, message.jobId),
  });
}
