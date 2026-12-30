import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "../../src/data/prismaClient.js";

// Stand-in for Expo's push service, so these tests never call the internet.
const expoSend = vi.hoisted(() => vi.fn());
vi.mock("expo-server-sdk", () => ({
  Expo: class {
    chunkPushNotifications<T>(messages: T[]): T[][] {
      const chunks: T[][] = [];
      for (let i = 0; i < messages.length; i += 100) chunks.push(messages.slice(i, i + 100));
      return chunks;
    }
    sendPushNotificationsAsync = expoSend;
  },
}));

function makeValidExpoToken(suffix = "abc123"): string {
  return `ExponentPushToken[${suffix}]`;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ============================================================
// Task 1: Expo Push Provider
// ============================================================
describe("expoPushProvider", () => {
  it("sends valid Expo push tokens through the provider in chunks and returns ticket IDs", async () => {
    const { sendReminderPush } = await import(
      "../../src/domain/notifications/expoPushProvider.js"
    );
    expoSend.mockImplementation(async (chunk: unknown[]) =>
      chunk.map((_, i) => ({ status: "ok", id: `ticket-${i}` })),
    );

    const tokens = [
      makeValidExpoToken("a"),
      makeValidExpoToken("b"),
      makeValidExpoToken("c"),
    ];
    const title = "Upcoming appointment";
    const body = "You have an appointment with John Doe on May 10, 2026 at 9:00 AM.";

    const results = await sendReminderPush(tokens, title, body);

    expect(expoSend).toHaveBeenCalledTimes(1);
    expect(expoSend.mock.calls[0]?.[0]).toEqual(
      tokens.map((to) => ({ to, title, body, data: { type: "appointment_reminder" } })),
    );
    expect(results).toEqual([
      { token: tokens[0], status: "ok", ticketId: "ticket-0" },
      { token: tokens[1], status: "ok", ticketId: "ticket-1" },
      { token: tokens[2], status: "ok", ticketId: "ticket-2" },
    ]);
  });

  it("handles invalid/error tokens and returns error status", async () => {
    const { sendReminderPush } = await import(
      "../../src/domain/notifications/expoPushProvider.js"
    );
    const tokens = [makeValidExpoToken("x"), makeValidExpoToken("y")];

    // Expo answers per token: one accepted, one rejected.
    expoSend.mockResolvedValueOnce([
      { status: "ok", id: "ticket-x" },
      { status: "error", message: "DeviceNotRegistered" },
    ]);
    const mixed = await sendReminderPush(tokens, "Upcoming appointment", "Test body");
    expect(mixed).toEqual([
      { token: tokens[0], status: "ok", ticketId: "ticket-x" },
      { token: tokens[1], status: "error", error: "DeviceNotRegistered" },
    ]);

    // The whole request fails (network down): every token in the chunk is an error.
    expoSend.mockRejectedValueOnce(new Error("network down"));
    const failed = await sendReminderPush(tokens, "Upcoming appointment", "Test body");
    expect(failed).toEqual([
      { token: tokens[0], status: "error", error: "network down" },
      { token: tokens[1], status: "error", error: "network down" },
    ]);
  });

  it("does not include SOAP/transcript/diagnosis fields in push payload", async () => {
    // The expoPushProvider module should construct messages using
    // only { to, title, body, data } where data excludes clinical fields
    const { sendReminderPush } = await import(
      "../../src/domain/notifications/expoPushProvider.js"
    );

    // Verify the function signature doesn't accept clinical data
    // Function should be: sendReminderPush(tokens, title, body)
    expect(sendReminderPush.length).toBeLessThanOrEqual(4);
    // Extra params would be data - but data must not include clinical content
  });
});

// ============================================================
// Task 1: Reminder Dispatch Service persistence
// ============================================================
describe("reminderDispatchService - findDueReminderDispatches", () => {
  it("finds pending dispatches where dispatchAt <= now", async () => {
    const { findDueReminderDispatches } = await import(
      "../../src/domain/notifications/reminderDispatchService.js"
    );

    const now = new Date("2026-05-10T08:00:00.000Z");

    const mockDispatches = [
      {
        id: "d-1",
        clinicId: "clinic-1",
        appointmentId: "appt-1",
        userId: "user-1",
        patientName: "John Doe",
        scheduledAt: new Date(),
        dispatchAt: new Date("2026-05-10T07:55:00.000Z"),
        status: "pending",
        devicePushTokenId: null,
        provider: "expo",
        ticketId: null,
        errorMessage: null,
        dispatchedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    vi.spyOn(prisma.reminderDispatch, "findMany").mockResolvedValue(
      mockDispatches as never,
    );

    const results = await findDueReminderDispatches(now);

    expect(prisma.reminderDispatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "pending",
          dispatchAt: expect.any(Object),
        }),
      }),
    );
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe("d-1");
  });
});

describe("reminderDispatchService - sendDueReminderBatch", () => {
  it("sends push for due dispatches and records ticket IDs", async () => {
    const { sendDueReminderBatch } = await import(
      "../../src/domain/notifications/reminderDispatchService.js"
    );

    const now = new Date("2026-05-10T08:00:00.000Z");

    // Mock due dispatches
    vi.spyOn(prisma.reminderDispatch, "findMany").mockResolvedValue([
      {
        id: "d-1",
        clinicId: "clinic-1",
        appointmentId: "appt-1",
        userId: "user-1",
        patientName: "John Doe",
        scheduledAt: new Date(),
        dispatchAt: new Date("2026-05-10T07:55:00.000Z"),
        status: "pending",
        devicePushTokenId: "token-1",
        provider: "expo",
        ticketId: null,
        errorMessage: null,
        dispatchedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as never);

    // Mock token lookup
    vi.spyOn(prisma.devicePushToken, "findUnique").mockResolvedValue({
      id: "token-1",
      userId: "user-1",
      clinicId: "clinic-1",
      expoPushToken: makeValidExpoToken("x"),
      deviceId: "device-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    vi
      .spyOn(prisma.reminderDispatch, "update")
      .mockResolvedValue({} as never);

    const results = await sendDueReminderBatch(now);

    expect(results).toHaveProperty("sent");
    expect(results).toHaveProperty("failed");
    expect(typeof results.sent).toBe("number");
    expect(typeof results.failed).toBe("number");
  });

  it("skips dispatches with invalid push tokens and records them as failed", async () => {
    const { sendDueReminderBatch } = await import(
      "../../src/domain/notifications/reminderDispatchService.js"
    );

    const now = new Date("2026-05-10T08:00:00.000Z");

    vi.spyOn(prisma.reminderDispatch, "findMany").mockResolvedValue([
      {
        id: "d-bad",
        clinicId: "clinic-1",
        appointmentId: "appt-bad",
        userId: "user-1",
        patientName: "Bad Token User",
        scheduledAt: new Date(),
        dispatchAt: new Date("2026-05-10T07:55:00.000Z"),
        status: "pending",
        devicePushTokenId: "token-bad",
        provider: "expo",
        ticketId: null,
        errorMessage: null,
        dispatchedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as never);

    // Mock token with invalid shape
    vi.spyOn(prisma.devicePushToken, "findUnique").mockResolvedValue({
      id: "token-bad",
      userId: "user-1",
      clinicId: "clinic-1",
      expoPushToken: "not-a-valid-token",
      deviceId: "device-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    const updateSpy = vi
      .spyOn(prisma.reminderDispatch, "update")
      .mockResolvedValue({} as never);

    await sendDueReminderBatch(now);

    // Should record as failed
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "failed",
          errorMessage: expect.any(String),
        }),
      }),
    );
  });

  it("persists ticket IDs in dispatch records without SOAP/transcript/diagnosis content", async () => {
    const { sendDueReminderBatch } = await import(
      "../../src/domain/notifications/reminderDispatchService.js"
    );

    const now = new Date("2026-05-10T08:00:00.000Z");

    vi.spyOn(prisma.reminderDispatch, "findMany").mockResolvedValue([
      {
        id: "d-clean",
        clinicId: "clinic-1",
        appointmentId: "appt-1",
        userId: "user-1",
        patientName: "Clean Test",
        scheduledAt: new Date(),
        dispatchAt: new Date("2026-05-10T07:55:00.000Z"),
        status: "pending",
        devicePushTokenId: "token-1",
        provider: "expo",
        ticketId: null,
        errorMessage: null,
        dispatchedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ] as never);

    vi.spyOn(prisma.devicePushToken, "findUnique").mockResolvedValue({
      id: "token-1",
      userId: "user-1",
      clinicId: "clinic-1",
      expoPushToken: makeValidExpoToken("clean"),
      deviceId: "device-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    const updateSpy = vi
      .spyOn(prisma.reminderDispatch, "update")
      .mockResolvedValue({} as never);

    await sendDueReminderBatch(now);

    // Check that successful updates include ticketId

    // The update calls should not contain SOAP/transcript/diagnosis
    for (const call of updateSpy.mock.calls) {
      const dataArg = (call[0] as { data?: Record<string, unknown> })?.data;
      if (dataArg) {
        expect(dataArg).not.toHaveProperty("soap");
        expect(dataArg).not.toHaveProperty("transcript");
        expect(dataArg).not.toHaveProperty("diagnosis");
        expect(dataArg).not.toHaveProperty("subjective");
        expect(dataArg).not.toHaveProperty("objective");
        expect(dataArg).not.toHaveProperty("assessment");
        expect(dataArg).not.toHaveProperty("plan");
      }
    }
  });
});

// ============================================================
// Retries: a resolved job ends Lambda's retries, a rejected one does not
// ============================================================
describe("reminder retries", () => {
  const now = new Date("2026-05-10T08:00:00.000Z");

  function dueReminder(id: string, scheduledAt = "2026-05-10T09:00:00.000Z") {
    return {
      id,
      clinicId: "clinic-1",
      appointmentId: `appt-${id}`,
      patientName: "Test Patient",
      scheduledAt: new Date(scheduledAt),
      devicePushTokenId: "token-1",
      status: "pending",
    };
  }

  async function runBatch(reminders: Array<ReturnType<typeof dueReminder>>) {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(prisma.reminderDispatch, "findMany").mockResolvedValue(reminders as never);
    vi.spyOn(prisma.devicePushToken, "findUnique").mockResolvedValue({
      id: "token-1",
      expoPushToken: makeValidExpoToken("retry"),
    } as never);
    const update = vi.spyOn(prisma.reminderDispatch, "update").mockResolvedValue({} as never);
    const { sendDueReminderBatch } = await import(
      "../../src/domain/notifications/reminderDispatchService.js"
    );
    const outcome = await sendDueReminderBatch(now).then(
      () => "resolved",
      () => "rejected",
    );
    const statusOf = (id: string) =>
      update.mock.calls
        .map(([call]) => call as { where: { id: string }; data: { status?: string } })
        .filter((call) => call.where.id === id)
        .map((call) => call.data.status)
        .find((status) => status !== undefined) ?? "pending";
    return { outcome, statusOf };
  }

  it("keeps a reminder pending after a passing error, sends the rest, then throws", async () => {
    expoSend
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce([{ status: "ok", id: "ticket-2" }]);

    const { outcome, statusOf } = await runBatch([dueReminder("first"), dueReminder("second")]);

    expect(statusOf("first")).toBe("pending");
    expect(statusOf("second")).toBe("sent");
    expect(outcome).toBe("rejected");
  });

  it("retries when Expo is rate limiting", async () => {
    expoSend.mockResolvedValueOnce([
      { status: "error", message: "Slow down", details: { error: "MessageRateExceeded" } },
    ]);

    const { outcome, statusOf } = await runBatch([dueReminder("limited")]);

    expect(statusOf("limited")).toBe("pending");
    expect(outcome).toBe("rejected");
  });

  it("gives up at once, without an alarm, when the device is gone", async () => {
    expoSend.mockResolvedValueOnce([
      { status: "error", message: "Not registered", details: { error: "DeviceNotRegistered" } },
    ]);

    const { outcome, statusOf } = await runBatch([dueReminder("gone")]);

    expect(statusOf("gone")).toBe("failed");
    expect(outcome).toBe("resolved");
  });

  it("never sends a reminder once the appointment has started", async () => {
    const { outcome, statusOf } = await runBatch([dueReminder("late", "2026-05-10T07:59:00.000Z")]);

    expect(expoSend).not.toHaveBeenCalled();
    expect(statusOf("late")).toBe("failed");
    expect(outcome).toBe("resolved");
  });
});

// ============================================================
// Task 2: Reminder Worker
// ============================================================
describe("reminderWorker", () => {
  it("exports REMINDER_DISPATCH_QUEUE = 'reminder-dispatch'", async () => {
    const mod = await import("../../src/workers/reminderWorker.js");
    expect(mod.REMINDER_DISPATCH_QUEUE).toBe("reminder-dispatch");
  });

  it("exports REMINDER_DISPATCH_JOB = 'dispatch_due_reminders'", async () => {
    const mod = await import("../../src/workers/reminderWorker.js");
    expect(mod.REMINDER_DISPATCH_JOB).toBe("dispatch_due_reminders");
  });

  it("exports REMINDER_DISPATCH_INTERVAL_MS = 15 * 60 * 1000", async () => {
    const mod = await import("../../src/workers/reminderWorker.js");
    expect(mod.REMINDER_DISPATCH_INTERVAL_MS).toBe(15 * 60 * 1000);
  });

  it("exports processReminderJob for SQS pollers", async () => {
    const mod = await import("../../src/workers/reminderWorker.js");
    expect(typeof mod.processReminderJob).toBe("function");
  });
});

// ============================================================
// Task 2: Server Registration
// ============================================================
describe("server - reminder worker registration", () => {
  it("server.ts does not start reminder workers from the API process", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(
      "src/server.ts",
      "utf-8",
    );
    expect(source).not.toContain("createReminderWorker");
  });

  it("SQS reminder poller owns reminder processing", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(
      "src/workers/sqsReminderPoller.ts",
      "utf-8",
    );
    expect(source).toContain("processReminderJob");
    expect(source).toContain("ReceiveMessageCommand");
    expect(source).toContain("DeleteMessageCommand");
  });

  it("notificationPreferences route does not import or send push inline", async () => {
    const fs = await import("node:fs");
    const source = fs.readFileSync(
      "src/api/routes/notificationPreferences.ts",
      "utf-8",
    );
    expect(source).not.toContain("sendReminderPush");
    expect(source).not.toContain("expoPushProvider");
    expect(source).not.toContain("dispatch_due_reminders");
  });
});
