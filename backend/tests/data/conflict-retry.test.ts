import { describe, expect, it, vi } from "vitest";

import { isRetryableConflict, withConflictRetry } from "../../src/data/conflictRetry.js";

const noSleep = { sleep: async () => undefined, random: () => 0 };

describe("isRetryableConflict", () => {
  it.each([
    ["a pg serialization failure", { code: "40001", message: "could not serialize" }],
    ["a Prisma write-conflict error", { code: "P2034", message: "Transaction failed" }],
    ["a DSQL OC000 message", new Error("change conflicts with another transaction (OC000)")],
    ["a DSQL OC001 message", new Error("schema has been updated by another transaction (OC001)")],
    [
      // The exact shape Prisma's pg adapter threw for a real DSQL conflict.
      "Prisma's adapter error for a DSQL conflict",
      { name: "DriverAdapterError", message: "TransactionWriteConflict", cause: { originalCode: "40001" } },
    ],
    [
      "a driver error wrapped by Prisma",
      { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40001" } } } },
    ],
  ])("retries %s", (_label, error) => {
    expect(isRetryableConflict(error)).toBe(true);
  });

  it.each([
    ["a unique violation", { code: "P2002", message: "Unique constraint failed" }],
    ["a plain error", new Error("boom")],
    ["a non-object", "OC000"],
  ])("does not retry %s", (_label, error) => {
    expect(isRetryableConflict(error)).toBe(false);
  });
});

describe("withConflictRetry", () => {
  it("re-runs the work after a conflict and returns its result", async () => {
    const work = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce({ code: "40001" })
      .mockResolvedValueOnce("committed");

    await expect(withConflictRetry(work, noSleep)).resolves.toBe("committed");
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("gives up after the attempt limit and rethrows the conflict", async () => {
    const conflict = { code: "40001" };
    const work = vi.fn<() => Promise<string>>().mockRejectedValue(conflict);

    await expect(withConflictRetry(work, { ...noSleep, attempts: 3 })).rejects.toBe(conflict);
    expect(work).toHaveBeenCalledTimes(3);
  });

  it("does not retry other errors", async () => {
    const work = vi.fn<() => Promise<string>>().mockRejectedValue(new Error("bad input"));

    await expect(withConflictRetry(work, noSleep)).rejects.toThrow("bad input");
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("backs off exponentially between attempts", async () => {
    const delays: number[] = [];
    const work = vi.fn<() => Promise<string>>().mockRejectedValue({ code: "40001" });

    await expect(
      withConflictRetry(work, {
        attempts: 4,
        baseDelayMs: 10,
        random: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toBeDefined();
    expect(delays).toEqual([10, 20, 40]);
  });
});
