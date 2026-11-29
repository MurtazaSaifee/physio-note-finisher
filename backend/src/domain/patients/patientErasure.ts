import { prisma } from "../../data/prismaClient.js";
import { deleteObject } from "../../infrastructure/s3/s3Client.js";
import { createLogger } from "../../observability/logger.js";
import { PatientNotFoundError } from "./patientService.js";

/**
 * Permanently deletes one patient and everything recorded about them: the
 * profile, sessions, SOAP notes, AI drafts and transcripts, recordings,
 * exported PDFs, consents, appointments and their reminders, and the audit
 * events of those sessions. A patient can ask for this under India's DPDP
 * Act; the clinic's other patients are untouched.
 *
 * Guards against a slip of the finger: the patient must be archived first,
 * and the request must repeat the patient's name.
 *
 * Order: each batch's files go first, then its rows, children before
 * parents, so a run stopped halfway can simply be run again and finishes
 * the job. Rows go in batches of 200 because Aurora DSQL caps how many rows
 * one statement may change.
 *
 * Not covered here, and said so to the clinician: database backups (they
 * age out within 14 days) and anything already shared outside the app.
 */

const BATCH_SIZE = 200;
const logger = createLogger({ component: "patientErasure" });

export class PatientNotArchivedError extends Error {
  constructor() {
    super("Archive the patient before deleting them permanently");
    this.name = "PatientNotArchivedError";
  }
}

export class PatientNameMismatchError extends Error {
  constructor() {
    super("The name does not match this patient");
    this.name = "PatientNameMismatchError";
  }
}

export type PatientErasureResult = {
  sessions: number;
  notes: number;
  recordings: number;
  exports: number;
  appointments: number;
  consents: number;
  files: number;
};

type ErasureDeps = {
  deleteFile?: (storageKey: string) => Promise<void>;
};

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
}

/**
 * Repeats "take the next batch, clean up its files, delete it" until no row
 * is left. Deleting the batch is what moves the loop on, so no cursor is
 * needed and a crash loses nothing. A batch that deletes nothing would loop
 * for ever, so it stops with an error instead.
 */
async function drain<Row extends { id: string }>(
  nextBatch: () => Promise<Row[]>,
  removeBatch: (rows: Row[]) => Promise<{ count: number }>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await nextBatch();
    if (rows.length === 0) {
      return total;
    }
    const { count } = await removeBatch(rows);
    if (count === 0) {
      throw new Error("Patient erasure made no progress on a batch");
    }
    total += count;
  }
}

export async function erasePatient(
  input: { clinicId: string; patientId: string; confirmFullName: string },
  deps: ErasureDeps = {},
): Promise<PatientErasureResult> {
  const { clinicId, patientId } = input;
  const removeFile = deps.deleteFile ?? deleteObject;
  const clinicPrefix = `clinics/${clinicId}/`;

  const patient = await prisma.patient.findFirst({
    where: { id: patientId, clinicId },
    select: { fullName: true, archivedAt: true },
  });
  if (!patient) {
    throw new PatientNotFoundError();
  }
  if (!patient.archivedAt) {
    throw new PatientNotArchivedError();
  }
  if (normalizeName(patient.fullName) !== normalizeName(input.confirmFullName)) {
    throw new PatientNameMismatchError();
  }

  // A recording's file is named by both its upload and its job; delete it once.
  const removed = new Set<string>();
  async function removeFiles(keys: Array<string | null | undefined>): Promise<void> {
    for (const key of keys) {
      // Only this clinic's own files, whatever a row says.
      if (!key || !key.startsWith(clinicPrefix) || removed.has(key)) {
        continue;
      }
      await removeFile(key);
      removed.add(key);
    }
  }

  const owned = { clinicId, patientId };
  const take = BATCH_SIZE;

  const exports = await drain(
    () => prisma.exportRecord.findMany({ where: owned, select: { id: true, fileStorageKey: true }, take }),
    async (rows) => {
      await removeFiles(rows.map((row) => row.fileStorageKey));
      return prisma.exportRecord.deleteMany({ where: { clinicId, id: { in: rows.map((row) => row.id) } } });
    },
  );

  const recordings = await drain(
    () => prisma.voiceJob.findMany({ where: owned, select: { id: true, storageKey: true }, take }),
    async (rows) => {
      await removeFiles(rows.map((row) => row.storageKey));
      return prisma.voiceJob.deleteMany({ where: { clinicId, id: { in: rows.map((row) => row.id) } } });
    },
  );

  // Like voiceUploadService: the upload table is absent in no-database local
  // mode, where uploads live in memory and nothing here needs deleting.
  const voiceUploads = (prisma as unknown as { voiceUpload?: typeof prisma.voiceUpload }).voiceUpload;
  if (voiceUploads) {
    await drain(
      () => voiceUploads.findMany({ where: owned, select: { id: true, storageKey: true }, take }),
      async (rows) => {
        await removeFiles(rows.map((row) => row.storageKey));
        return voiceUploads.deleteMany({ where: { clinicId, id: { in: rows.map((row) => row.id) } } });
      },
    );
  }

  const notes = await drain(
    () => prisma.progressNote.findMany({ where: owned, select: { id: true }, take }),
    (rows) => prisma.progressNote.deleteMany({ where: { clinicId, id: { in: rows.map((row) => row.id) } } }),
  );

  const sessions = await drain(
    () => prisma.session.findMany({ where: owned, select: { id: true }, take }),
    async (rows) => {
      const sessionIds = rows.map((row) => row.id);
      await prisma.auditEvent.deleteMany({ where: { clinicId, sessionId: { in: sessionIds } } });
      return prisma.session.deleteMany({ where: { clinicId, id: { in: sessionIds } } });
    },
  );

  const appointments = await drain(
    () => prisma.appointment.findMany({ where: owned, select: { id: true }, take }),
    async (rows) => {
      const appointmentIds = rows.map((row) => row.id);
      await prisma.reminderDispatch.deleteMany({ where: { clinicId, appointmentId: { in: appointmentIds } } });
      return prisma.appointment.deleteMany({ where: { clinicId, id: { in: appointmentIds } } });
    },
  );

  const consents = await drain(
    () => prisma.patientConsent.findMany({ where: owned, select: { id: true }, take }),
    (rows) => prisma.patientConsent.deleteMany({ where: { clinicId, id: { in: rows.map((row) => row.id) } } }),
  );

  await prisma.patient.deleteMany({ where: { id: patientId, clinicId } });

  const result = { sessions, notes, recordings, exports, appointments, consents, files: removed.size };
  // Counts only: no name or clinical text in the log.
  logger.info("patient.erased", { clinicId, patientId, ...result });
  return result;
}
