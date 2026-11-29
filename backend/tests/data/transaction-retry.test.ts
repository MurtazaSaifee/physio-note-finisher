import { describe, expect, it } from "vitest";

import { prisma } from "../../src/data/prismaClient.js";

describe.runIf(Boolean(process.env.DATABASE_URL?.trim()))("prisma.$transaction retry", () => {
  it("re-runs an interactive transaction that hit a write conflict", async () => {
    let attempts = 0;
    const result = await prisma.$transaction(async (tx) => {
      attempts += 1;
      await tx.$queryRaw`select 1`;
      if (attempts === 1) {
        // The shape Prisma's pg adapter throws for an Aurora DSQL conflict.
        throw Object.assign(new Error("TransactionWriteConflict"), {
          cause: { originalCode: "40001" },
        });
      }
      return "committed";
    });

    expect(result).toBe("committed");
    expect(attempts).toBe(2);
  });

  it("does not re-run a transaction that failed for another reason", async () => {
    let attempts = 0;
    await expect(
      prisma.$transaction(async () => {
        attempts += 1;
        throw new Error("validation failed");
      }),
    ).rejects.toThrow("validation failed");
    expect(attempts).toBe(1);
  });
});
