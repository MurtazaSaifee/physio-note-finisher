-- Usage counters for quotas and abuse limits (see schema.prisma).
-- One DDL statement per transaction; the index builds asynchronously.

BEGIN;

CREATE TABLE "UsageCounter" (
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UsageCounter_pkey" PRIMARY KEY ("key","windowStart")
);

COMMIT;

BEGIN;

CREATE INDEX ASYNC "UsageCounter_expiresAt_idx" ON "UsageCounter"("expiresAt");

COMMIT;
