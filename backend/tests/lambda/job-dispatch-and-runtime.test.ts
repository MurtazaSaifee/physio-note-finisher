import { InvokeCommand } from "@aws-sdk/client-lambda";
import { describe, expect, it, vi } from "vitest";

import {
  createLambdaJobSender,
  parseJobDispatchMode,
} from "../../src/infrastructure/jobs/jobDispatch.js";
import { assertLambdaRuntimeEnv, once } from "../../src/lambda/runtime.js";
import { createDispatchingStageQueue } from "../../src/workers/voiceWorker.js";

describe("createLambdaJobSender", () => {
  it("invokes the worker asynchronously with only the job pointer", async () => {
    const send = vi.fn(async () => ({ StatusCode: 202 }));
    const sender = createLambdaJobSender("voice", { functionName: "physio-worker", client: { send } });

    await expect(sender({ jobType: "transcription", jobId: "job-1" })).resolves.toEqual({
      id: "job-1",
    });

    const command = send.mock.calls[0]![0] as unknown as InvokeCommand;
    expect(command).toBeInstanceOf(InvokeCommand);
    expect(command.input.FunctionName).toBe("physio-worker");
    expect(command.input.InvocationType).toBe("Event");
    expect(JSON.parse(Buffer.from(command.input.Payload as Uint8Array).toString("utf8"))).toEqual({
      kind: "job",
      queue: "voice",
      jobType: "transcription",
      jobId: "job-1",
    });
  });

  it("fails when Lambda does not accept the event", async () => {
    const sender = createLambdaJobSender("export", {
      functionName: "physio-worker",
      client: { send: async () => ({ StatusCode: 500 }) },
    });

    await expect(sender({ jobType: "generate_pdf", jobId: "export-1" })).rejects.toThrow(
      /not accepted/,
    );
  });

  it("needs a worker function name", async () => {
    const sender = createLambdaJobSender("voice", {
      functionName: "",
      client: { send: async () => ({ StatusCode: 202 }) },
    });
    const saved = process.env.WORKER_FUNCTION_NAME;
    delete process.env.WORKER_FUNCTION_NAME;
    try {
      await expect(sender({ jobType: "soap", jobId: "job-1" })).rejects.toThrow(
        /WORKER_FUNCTION_NAME/,
      );
    } finally {
      if (saved !== undefined) process.env.WORKER_FUNCTION_NAME = saved;
    }
  });

  it("is what a dispatching stage queue sends voice stages through", async () => {
    const send = vi.fn(async () => ({ StatusCode: 202 }));
    const queue = createDispatchingStageQueue(
      createLambdaJobSender("voice", { functionName: "physio-worker", client: { send } }),
    );

    await expect(queue.add("soap", { jobId: "job-1" }, { jobId: "job-1-soap" })).resolves.toEqual({
      id: "job-1",
    });
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("parseJobDispatchMode", () => {
  it("defaults to sqs and accepts lambda", () => {
    expect(parseJobDispatchMode({})).toBe("sqs");
    expect(parseJobDispatchMode({ JOB_DISPATCH: "lambda" })).toBe("lambda");
    expect(() => parseJobDispatchMode({ JOB_DISPATCH: "kafka" })).toThrow();
  });
});

describe("assertLambdaRuntimeEnv", () => {
  const valid = {
    APP_ENV: "production",
    NODE_ENV: "production",
    JOB_DISPATCH: "lambda",
    WORKER_FUNCTION_NAME: "physio-worker",
    DATABASE_URL: "postgresql://app@abc.dsql.ap-south-1.on.aws/postgres",
    DATABASE_AUTH: "dsql-iam",
    S3_BUCKET: "physio-files",
    S3_REGION: "ap-south-1",
  };

  it("accepts a complete Lambda configuration", () => {
    expect(() => assertLambdaRuntimeEnv(valid)).not.toThrow();
  });

  it("refuses local mode", () => {
    expect(() => assertLambdaRuntimeEnv({ ...valid, APP_ENV: "local", NODE_ENV: "development" })).toThrow(
      /staging or production/,
    );
  });

  it("lists every missing setting at once", () => {
    expect(() =>
      assertLambdaRuntimeEnv({
        APP_ENV: "staging",
        NODE_ENV: "staging",
        TRUST_PROXY: "true",
      }),
    ).toThrow(
      /JOB_DISPATCH must be lambda; WORKER_FUNCTION_NAME is required; DATABASE_URL is required; DATABASE_AUTH must be dsql-iam; S3_BUCKET and S3_REGION are required; TRUST_PROXY must not be true/,
    );
  });
});

describe("once", () => {
  it("shares one start-up between concurrent callers", async () => {
    const init = vi.fn(async () => "ready");
    const start = once(init);

    await expect(Promise.all([start(), start()])).resolves.toEqual(["ready", "ready"]);
    expect(init).toHaveBeenCalledTimes(1);
  });
});
