-- Aurora DSQL baseline: the whole schema as of prisma/migrations/20261126_dsql_portable_types.
-- Generated with: aurora-dsql-prisma migrate prisma/schema.prisma -o <this file>
-- One DDL statement per transaction (a DSQL rule); indexes build with CREATE INDEX ASYNC.

BEGIN;

CREATE SCHEMA IF NOT EXISTS "public";

COMMIT;

BEGIN;

CREATE TABLE "Clinic" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Clinic_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "Patient" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "dateOfBirth" TIMESTAMP(3),
    "sex" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "addressLine" TEXT,
    "clinicalNotes" TEXT,
    "conditionTags" JSONB NOT NULL DEFAULT '[]',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Patient_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "visitType" TEXT NOT NULL,
    "noteStatus" TEXT NOT NULL,
    "finalNote" TEXT,
    "patientSummary" TEXT,
    "priorPlan" TEXT,
    "carryForwardContext" TEXT,
    "activeTemplateSnapshotLabel" TEXT,
    "activeTemplateSnapshotCategories" JSONB NOT NULL DEFAULT '[]',
    "activeTemplateSnapshotSource" TEXT,
    "activeTemplateApplyMode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "ProgressNote" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "subjective" TEXT,
    "objective" TEXT,
    "assessment" TEXT,
    "plan" TEXT,
    "templateKey" TEXT,
    "templateSnapshotLabel" TEXT,
    "templateSnapshotCategories" JSONB NOT NULL DEFAULT '[]',
    "templateSnapshotSource" TEXT,
    "templateApplyMode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProgressNote_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "CustomTemplateCategory" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomTemplateCategory_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "CustomTemplate" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'custom',
    "subjective" TEXT,
    "objective" TEXT,
    "assessment" TEXT,
    "plan" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomTemplate_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "CustomTemplateCategoryLink" (
    "templateId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,

    CONSTRAINT "CustomTemplateCategoryLink_pkey" PRIMARY KEY ("templateId","categoryId")
);

COMMIT;

BEGIN;

CREATE TABLE "Appointment" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT,
    "patientNameSnapshot" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "linkedSessionId" TEXT,
    "notes" TEXT,
    "syncStatus" TEXT NOT NULL DEFAULT 'manual',
    "syncedAt" TIMESTAMP(3),
    "googleEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Appointment_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "ClinicianNotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "defaultReminderTiming" TEXT NOT NULL DEFAULT '30m',
    "pushEnabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClinicianNotificationPreference_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "DevicePushToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "expoPushToken" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DevicePushToken_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "GoogleCalendarConnection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "channelId" TEXT,
    "channelToken" TEXT,
    "channelExpiration" TIMESTAMP(3),
    "nextSyncToken" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleCalendarConnection_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "GoogleCalendarOAuthState" (
    "id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleCalendarOAuthState_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "dataHandlingAcknowledgementVersion" TEXT,
    "dataHandlingAcknowledgedAt" TIMESTAMP(3),
    "passwordHash" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "tokenVersion" INTEGER NOT NULL DEFAULT 0,
    "audioRetentionPeriod" TEXT NOT NULL DEFAULT '30d',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "replacedByTokenId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "ExportRecord" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "exportedByUserId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "fileStorageKey" TEXT,
    "fileSizeBytes" INTEGER,
    "fileStatus" TEXT DEFAULT 'pending',
    "fileError" TEXT,
    "fileExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExportRecord_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "OtpState" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "resends" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OtpState_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "VoiceJob" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "sessionId" TEXT,
    "uploadId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "stageState" TEXT NOT NULL DEFAULT 'queued_transcription',
    "audioUrl" TEXT,
    "storageKey" TEXT,
    "durationSeconds" INTEGER,
    "transcriptText" TEXT,
    "soapDraft" TEXT,
    "patientSummary" TEXT,
    "sttProviderRequestId" TEXT,
    "llmProviderRequestId" TEXT,
    "summaryProviderRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "resends" INTEGER NOT NULL DEFAULT 0,
    "stageRetries" JSONB,

    CONSTRAINT "VoiceJob_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "VoiceUpload" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "providerRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoiceUpload_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "PatientConsent" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "consentTextVersion" TEXT NOT NULL,
    "consentedAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientConsent_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE TABLE "ReminderDispatch" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "appointmentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "patientName" TEXT NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "dispatchAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "devicePushTokenId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'expo',
    "ticketId" TEXT,
    "errorMessage" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReminderDispatch_pkey" PRIMARY KEY ("id")
);

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Patient_clinicId_idx" ON "Patient"("clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Patient_clinicId_archivedAt_idx" ON "Patient"("clinicId", "archivedAt");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Patient_clinicId_fullName_idx" ON "Patient"("clinicId", "fullName");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Patient_clinicId_phone_idx" ON "Patient"("clinicId", "phone");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Patient_clinicId_email_idx" ON "Patient"("clinicId", "email");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "Patient_id_clinicId_key" ON "Patient"("id", "clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Session_clinicId_idx" ON "Session"("clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Session_clinicId_patientId_startedAt_idx" ON "Session"("clinicId", "patientId", "startedAt");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Session_clinicId_startedAt_idx" ON "Session"("clinicId", "startedAt");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "Session_id_clinicId_key" ON "Session"("id", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "ProgressNote_sessionId_key" ON "ProgressNote"("sessionId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ProgressNote_clinicId_patientId_idx" ON "ProgressNote"("clinicId", "patientId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ProgressNote_clinicId_sessionId_idx" ON "ProgressNote"("clinicId", "sessionId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "ProgressNote_id_clinicId_key" ON "ProgressNote"("id", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "ProgressNote_sessionId_clinicId_key" ON "ProgressNote"("sessionId", "clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "CustomTemplateCategory_clinicId_ownerUserId_idx" ON "CustomTemplateCategory"("clinicId", "ownerUserId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "CustomTemplateCategory_id_clinicId_key" ON "CustomTemplateCategory"("id", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "CustomTemplateCategory_clinicId_ownerUserId_label_key" ON "CustomTemplateCategory"("clinicId", "ownerUserId", "label");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "CustomTemplate_clinicId_ownerUserId_updatedAt_idx" ON "CustomTemplate"("clinicId", "ownerUserId", "updatedAt");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "CustomTemplate_id_clinicId_key" ON "CustomTemplate"("id", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "CustomTemplate_clinicId_ownerUserId_name_key" ON "CustomTemplate"("clinicId", "ownerUserId", "name");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "CustomTemplateCategoryLink_categoryId_idx" ON "CustomTemplateCategoryLink"("categoryId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Appointment_clinicId_idx" ON "Appointment"("clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Appointment_clinicId_scheduledAt_idx" ON "Appointment"("clinicId", "scheduledAt");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Appointment_clinicId_status_idx" ON "Appointment"("clinicId", "status");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "Appointment_clinicId_patientId_idx" ON "Appointment"("clinicId", "patientId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "Appointment_id_clinicId_key" ON "Appointment"("id", "clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ClinicianNotificationPreference_clinicId_userId_idx" ON "ClinicianNotificationPreference"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "ClinicianNotificationPreference_userId_clinicId_key" ON "ClinicianNotificationPreference"("userId", "clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "DevicePushToken_clinicId_userId_idx" ON "DevicePushToken"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "DevicePushToken_userId_clinicId_deviceId_key" ON "DevicePushToken"("userId", "clinicId", "deviceId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "GoogleCalendarConnection_clinicId_userId_idx" ON "GoogleCalendarConnection"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "GoogleCalendarConnection_userId_clinicId_key" ON "GoogleCalendarConnection"("userId", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "GoogleCalendarOAuthState_state_key" ON "GoogleCalendarOAuthState"("state");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "GoogleCalendarOAuthState_clinicId_userId_idx" ON "GoogleCalendarOAuthState"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "GoogleCalendarOAuthState_expiresAt_idx" ON "GoogleCalendarOAuthState"("expiresAt");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "User_email_key" ON "User"("email");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "User_clinicId_idx" ON "User"("clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "User_id_clinicId_key" ON "User"("id", "clinicId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "RefreshToken_sessionId_key" ON "RefreshToken"("sessionId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "RefreshToken_clinicId_userId_idx" ON "RefreshToken"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ExportRecord_clinicId_idx" ON "ExportRecord"("clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ExportRecord_clinicId_patientId_createdAt_idx" ON "ExportRecord"("clinicId", "patientId", "createdAt");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ExportRecord_clinicId_sessionId_idx" ON "ExportRecord"("clinicId", "sessionId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ExportRecord_clinicId_exportedByUserId_idx" ON "ExportRecord"("clinicId", "exportedByUserId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ExportRecord_clinicId_fileStatus_idx" ON "ExportRecord"("clinicId", "fileStatus");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "AuditEvent_clinicId_sessionId_timestamp_idx" ON "AuditEvent"("clinicId", "sessionId", "timestamp");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "AuditEvent_clinicId_userId_idx" ON "AuditEvent"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "OtpState_clinicId_userId_idx" ON "OtpState"("clinicId", "userId");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "OtpState_userId_clinicId_key" ON "OtpState"("userId", "clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceJob_clinicId_idx" ON "VoiceJob"("clinicId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceJob_clinicId_status_idx" ON "VoiceJob"("clinicId", "status");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceJob_clinicId_stageState_idx" ON "VoiceJob"("clinicId", "stageState");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceJob_clinicId_createdAt_idx" ON "VoiceJob"("clinicId", "createdAt");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "VoiceUpload_uploadId_key" ON "VoiceUpload"("uploadId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceUpload_clinicId_uploadId_idx" ON "VoiceUpload"("clinicId", "uploadId");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "VoiceUpload_clinicId_status_idx" ON "VoiceUpload"("clinicId", "status");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "PatientConsent_clinicId_patientId_type_status_idx" ON "PatientConsent"("clinicId", "patientId", "type", "status");

COMMIT;

BEGIN;

CREATE UNIQUE INDEX ASYNC "PatientConsent_clinicId_patientId_type_status_key" ON "PatientConsent"("clinicId", "patientId", "type", "status");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ReminderDispatch_clinicId_dispatchAt_idx" ON "ReminderDispatch"("clinicId", "dispatchAt");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ReminderDispatch_clinicId_status_idx" ON "ReminderDispatch"("clinicId", "status");

COMMIT;

BEGIN;

CREATE INDEX ASYNC "ReminderDispatch_clinicId_appointmentId_idx" ON "ReminderDispatch"("clinicId", "appointmentId");

COMMIT;

BEGIN;

ALTER TABLE "Patient" ADD CONSTRAINT "Patient_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "Session" ADD CONSTRAINT "Session_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "Session" ADD CONSTRAINT "Session_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ProgressNote" ADD CONSTRAINT "ProgressNote_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ProgressNote" ADD CONSTRAINT "ProgressNote_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ProgressNote" ADD CONSTRAINT "ProgressNote_sessionId_clinicId_fkey" FOREIGN KEY ("sessionId", "clinicId") REFERENCES "Session"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplateCategory" ADD CONSTRAINT "CustomTemplateCategory_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplateCategory" ADD CONSTRAINT "CustomTemplateCategory_ownerUserId_clinicId_fkey" FOREIGN KEY ("ownerUserId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplate" ADD CONSTRAINT "CustomTemplate_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplate" ADD CONSTRAINT "CustomTemplate_ownerUserId_clinicId_fkey" FOREIGN KEY ("ownerUserId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplateCategoryLink" ADD CONSTRAINT "CustomTemplateCategoryLink_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "CustomTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "CustomTemplateCategoryLink" ADD CONSTRAINT "CustomTemplateCategoryLink_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "CustomTemplateCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ClinicianNotificationPreference" ADD CONSTRAINT "ClinicianNotificationPreference_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "DevicePushToken" ADD CONSTRAINT "DevicePushToken_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "GoogleCalendarConnection" ADD CONSTRAINT "GoogleCalendarConnection_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "User" ADD CONSTRAINT "User_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_replacedByTokenId_fkey" FOREIGN KEY ("replacedByTokenId") REFERENCES "RefreshToken"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ExportRecord" ADD CONSTRAINT "ExportRecord_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ExportRecord" ADD CONSTRAINT "ExportRecord_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ExportRecord" ADD CONSTRAINT "ExportRecord_sessionId_clinicId_fkey" FOREIGN KEY ("sessionId", "clinicId") REFERENCES "Session"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ExportRecord" ADD CONSTRAINT "ExportRecord_exportedByUserId_clinicId_fkey" FOREIGN KEY ("exportedByUserId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "OtpState" ADD CONSTRAINT "OtpState_userId_clinicId_fkey" FOREIGN KEY ("userId", "clinicId") REFERENCES "User"("id", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "OtpState" ADD CONSTRAINT "OtpState_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;

COMMIT;

BEGIN;

ALTER TABLE "ReminderDispatch" ADD CONSTRAINT "ReminderDispatch_devicePushTokenId_fkey" FOREIGN KEY ("devicePushTokenId") REFERENCES "DevicePushToken"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;

COMMIT;
