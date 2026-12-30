-- Which worker attempt holds a voice job, so a retry can tell a dead attempt
-- from a running one (see voiceStageClaim.ts).
ALTER TABLE "VoiceJob" ADD COLUMN "claimId" TEXT;
ALTER TABLE "VoiceJob" ADD COLUMN "claimExpiresAt" TIMESTAMP(3);
ALTER TABLE "VoiceJob" ADD COLUMN "stageAttempts" INTEGER;
