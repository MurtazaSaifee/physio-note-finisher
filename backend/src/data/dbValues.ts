// Status-like columns are stored as TEXT and list columns as JSON so the same
// schema runs on PostgreSQL and Aurora DSQL (no CREATE TYPE, no array columns).
// These helpers turn database values back into the shared contract types and
// fail loudly on anything unexpected instead of passing bad data to clients.
import type { AppointmentStatus, SyncStatus } from "../../../shared/contracts/appointments.js";
import type {
  ExportRecordAction,
  ExportRecordFormat,
  ExportRecordType,
} from "../../../shared/contracts/exports.js";
import type { PatientSex } from "../../../shared/contracts/patients.js";
import type { NoteStatus } from "../../../shared/contracts/sessions.js";

export const PATIENT_SEX_VALUES = ["female", "male", "other", "prefer_not_to_say"] as const satisfies readonly PatientSex[];
export const NOTE_STATUS_VALUES = ["draft", "finalized", "reopened"] as const satisfies readonly NoteStatus[];
export const APPOINTMENT_STATUS_VALUES = ["upcoming", "completed", "cancelled", "missed"] as const satisfies readonly AppointmentStatus[];
export const APPOINTMENT_SYNC_STATUS_VALUES = ["manual", "synced", "pending", "failed"] as const satisfies readonly SyncStatus[];
export const EXPORT_RECORD_ACTION_VALUES = ["saved", "shared", "share_opened", "copied"] as const satisfies readonly ExportRecordAction[];
export const EXPORT_RECORD_TYPE_VALUES = ["fullNote", "patientSummary"] as const satisfies readonly ExportRecordType[];
export const EXPORT_RECORD_FORMAT_VALUES = ["pdf", "text"] as const satisfies readonly ExportRecordFormat[];
export const VOICE_JOB_STATUS_VALUES = ["queued", "processing", "succeeded", "failed"] as const;
export const VOICE_UPLOAD_STATUS_VALUES = ["created", "uploading", "uploaded", "completed", "failed"] as const;

export class InvalidDbValueError extends Error {
  constructor(column: string) {
    super(`Unexpected stored value in ${column}`);
    this.name = "InvalidDbValueError";
  }
}

export function dbEnum<const T extends string>(
  value: string,
  allowed: readonly T[],
  column: string,
): T {
  if ((allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  throw new InvalidDbValueError(column);
}

export function dbEnumOrNull<const T extends string>(
  value: string | null,
  allowed: readonly T[],
  column: string,
): T | null {
  return value === null ? null : dbEnum(value, allowed, column);
}

export function dbStringArray(value: unknown, column: string): string[] {
  if (value === null || value === undefined) {
    return [];
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return value;
  }
  throw new InvalidDbValueError(column);
}
