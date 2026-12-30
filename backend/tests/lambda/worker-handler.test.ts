import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { LAMBDA_JOB_ATTEMPTS } from "../../src/domain/voice/voiceJobService.js";
import { createWorkerHandler, type WorkerDeps } from "../../src/lambda/worker.js";

// Not part of the public copy of this repository.
const LAMBDA_TERRAFORM = new URL("../../../infra/lambda.tf", import.meta.url);

function fakeDeps(): { [K in keyof WorkerDeps]: ReturnType<typeof vi.fn> } & WorkerDeps {
  return {
    processVoice: vi.fn(async () => undefined),
    processExport: vi.fn(async () => undefined),
    processCalendar: vi.fn(async () => undefined),
    processReminder: vi.fn(async () => undefined),
    runRetention: vi.fn(async () => undefined),
    runReminders: vi.fn(async () => undefined),
  };
}

describe("worker Lambda handler", () => {
  it.each([
    ["voice", "processVoice", "transcription", "job-1"],
    ["export", "processExport", "generate_pdf", "export-1"],
    ["calendar", "processCalendar", "push", "clinic:user:appt"],
    ["reminder", "processReminder", "dispatch_due_reminders", "r-1"],
  ] as const)("sends a %s job to its handler", async (queue, method, jobType, jobId) => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = fakeDeps();
    const handler = createWorkerHandler(async () => deps);

    await expect(handler({ kind: "job", queue, jobType, jobId })).resolves.toEqual({ ok: true });

    expect(deps[method]).toHaveBeenCalledWith(jobType, jobId);
    const others = (Object.keys(deps) as Array<keyof WorkerDeps>).filter((key) => key !== method);
    for (const key of others) {
      expect(deps[key]).not.toHaveBeenCalled();
    }
  });

  it.each([
    ["retention", "runRetention"],
    ["reminders", "runReminders"],
  ] as const)("runs the %s schedule", async (task, method) => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = fakeDeps();
    const handler = createWorkerHandler(async () => deps);

    await handler({ kind: "schedule", task });

    expect(deps[method]).toHaveBeenCalledTimes(1);
  });

  it("rethrows a job failure so Lambda retries it and then dead-letters it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const deps = fakeDeps();
    deps.processExport.mockRejectedValueOnce(new Error("S3 down"));
    const handler = createWorkerHandler(async () => deps);

    await expect(
      handler({ kind: "job", queue: "export", jobType: "generate_pdf", jobId: "export-1" }),
    ).rejects.toThrow("S3 down");
  });

  it.runIf(existsSync(LAMBDA_TERRAFORM))("counts the attempts Terraform configures", () => {
    const terraform = readFileSync(LAMBDA_TERRAFORM, "utf8");
    const retries = Number(/maximum_retry_attempts\s*=\s*(\d+)/.exec(terraform)?.[1]);

    expect(LAMBDA_JOB_ATTEMPTS).toBe(1 + retries);
  });

  it.each([
    ["an empty event", {}],
    ["an unknown queue", { kind: "job", queue: "email", jobType: "x", jobId: "1" }],
    ["a blank job id", { kind: "job", queue: "voice", jobType: "transcription", jobId: " " }],
    ["an unknown schedule", { kind: "schedule", task: "backup" }],
  ])("rejects %s", async (_label, event) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deps = fakeDeps();
    const handler = createWorkerHandler(async () => deps);

    await expect(handler(event)).rejects.toThrow("Unknown worker event");
  });
});
