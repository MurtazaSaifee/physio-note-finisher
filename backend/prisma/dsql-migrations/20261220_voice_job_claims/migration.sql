-- Which worker attempt holds a voice job, so a retry can tell a dead attempt
-- from a running one (see voiceStageClaim.ts).
-- One DDL statement per transaction. The columns are nullable and the old code
-- ignores them, so a half-applied migration is safe.

BEGIN;

ALTER TABLE "VoiceJob" ADD COLUMN "claimId" TEXT;

COMMIT;

BEGIN;

ALTER TABLE "VoiceJob" ADD COLUMN "claimExpiresAt" TIMESTAMP(3);

COMMIT;

BEGIN;

ALTER TABLE "VoiceJob" ADD COLUMN "stageAttempts" INTEGER;

COMMIT;
