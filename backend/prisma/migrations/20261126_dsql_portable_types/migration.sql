-- Portable column types so one schema runs on PostgreSQL and Aurora DSQL.
-- DSQL has no CREATE TYPE (enums) and no array columns, so enums become TEXT
-- (allowed values are checked in backend/src/data/dbValues.ts) and string
-- arrays become JSONB lists. Existing values are kept.

ALTER TABLE "Patient" ALTER COLUMN "sex" TYPE TEXT USING "sex"::text;
ALTER TABLE "Session" ALTER COLUMN "noteStatus" TYPE TEXT USING "noteStatus"::text;
ALTER TABLE "Appointment" ALTER COLUMN "status" TYPE TEXT USING "status"::text;

ALTER TABLE "Appointment" ALTER COLUMN "syncStatus" DROP DEFAULT;
ALTER TABLE "Appointment" ALTER COLUMN "syncStatus" TYPE TEXT USING "syncStatus"::text;
ALTER TABLE "Appointment" ALTER COLUMN "syncStatus" SET DEFAULT 'manual';

ALTER TABLE "ExportRecord" ALTER COLUMN "action" TYPE TEXT USING "action"::text;
ALTER TABLE "ExportRecord" ALTER COLUMN "type" TYPE TEXT USING "type"::text;
ALTER TABLE "ExportRecord" ALTER COLUMN "format" TYPE TEXT USING "format"::text;

ALTER TABLE "VoiceJob" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "VoiceJob" ALTER COLUMN "status" TYPE TEXT USING "status"::text;
ALTER TABLE "VoiceJob" ALTER COLUMN "status" SET DEFAULT 'queued';

ALTER TABLE "VoiceUpload" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "VoiceUpload" ALTER COLUMN "status" TYPE TEXT USING "status"::text;
ALTER TABLE "VoiceUpload" ALTER COLUMN "status" SET DEFAULT 'created';

DROP TYPE "PatientSex";
DROP TYPE "NoteStatus";
DROP TYPE "AppointmentStatus";
DROP TYPE "SyncStatus";
DROP TYPE "ExportRecordAction";
DROP TYPE "ExportRecordType";
DROP TYPE "ExportRecordFormat";
DROP TYPE "VoiceJobStatus";
DROP TYPE "VoiceUploadStatus";

ALTER TABLE "Patient" ALTER COLUMN "conditionTags" DROP DEFAULT;
ALTER TABLE "Patient" ALTER COLUMN "conditionTags" TYPE JSONB USING to_jsonb("conditionTags");
ALTER TABLE "Patient" ALTER COLUMN "conditionTags" SET DEFAULT '[]';

ALTER TABLE "Session" ALTER COLUMN "activeTemplateSnapshotCategories" DROP DEFAULT;
ALTER TABLE "Session" ALTER COLUMN "activeTemplateSnapshotCategories" TYPE JSONB USING to_jsonb("activeTemplateSnapshotCategories");
ALTER TABLE "Session" ALTER COLUMN "activeTemplateSnapshotCategories" SET DEFAULT '[]';

ALTER TABLE "ProgressNote" ALTER COLUMN "templateSnapshotCategories" DROP DEFAULT;
ALTER TABLE "ProgressNote" ALTER COLUMN "templateSnapshotCategories" TYPE JSONB USING to_jsonb("templateSnapshotCategories");
ALTER TABLE "ProgressNote" ALTER COLUMN "templateSnapshotCategories" SET DEFAULT '[]';

-- The old array columns allowed NULL; the JSON lists are required (default []).
UPDATE "Patient" SET "conditionTags" = '[]' WHERE "conditionTags" IS NULL;
UPDATE "Session" SET "activeTemplateSnapshotCategories" = '[]' WHERE "activeTemplateSnapshotCategories" IS NULL;
UPDATE "ProgressNote" SET "templateSnapshotCategories" = '[]' WHERE "templateSnapshotCategories" IS NULL;
ALTER TABLE "Patient" ALTER COLUMN "conditionTags" SET NOT NULL;
ALTER TABLE "Session" ALTER COLUMN "activeTemplateSnapshotCategories" SET NOT NULL;
ALTER TABLE "ProgressNote" ALTER COLUMN "templateSnapshotCategories" SET NOT NULL;
