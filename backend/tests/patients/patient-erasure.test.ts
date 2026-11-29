import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { prisma } from "../../src/data/prismaClient.js";
import {
  erasePatient,
  PatientNameMismatchError,
  PatientNotArchivedError,
} from "../../src/domain/patients/patientErasure.js";
import { PatientNotFoundError } from "../../src/domain/patients/patientService.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("erasePatient guards", () => {
  it("refuses a patient that is not archived yet", async () => {
    vi.spyOn(prisma.patient, "findFirst").mockResolvedValue({
      fullName: "Asha Rao",
      archivedAt: null,
    } as never);

    await expect(
      erasePatient({ clinicId: "clinic-1", patientId: "patient-1", confirmFullName: "Asha Rao" }),
    ).rejects.toBeInstanceOf(PatientNotArchivedError);
  });

  it("refuses when the name does not match", async () => {
    vi.spyOn(prisma.patient, "findFirst").mockResolvedValue({
      fullName: "Asha Rao",
      archivedAt: new Date(),
    } as never);

    await expect(
      erasePatient({ clinicId: "clinic-1", patientId: "patient-1", confirmFullName: "Asha Reddy" }),
    ).rejects.toBeInstanceOf(PatientNameMismatchError);
  });

  it("reports a patient of another clinic as not found", async () => {
    vi.spyOn(prisma.patient, "findFirst").mockResolvedValue(null);

    await expect(
      erasePatient({ clinicId: "clinic-2", patientId: "patient-1", confirmFullName: "Asha Rao" }),
    ).rejects.toBeInstanceOf(PatientNotFoundError);
  });
});

const hasDatabase = Boolean(process.env.DATABASE_URL?.trim());
const createdClinicIds: string[] = [];

async function cleanUpClinic(clinicId: string): Promise<void> {
  await prisma.auditEvent.deleteMany({ where: { clinicId } });
  await prisma.reminderDispatch.deleteMany({ where: { clinicId } });
  await prisma.exportRecord.deleteMany({ where: { clinicId } });
  await prisma.voiceJob.deleteMany({ where: { clinicId } });
  await prisma.voiceUpload.deleteMany({ where: { clinicId } });
  await prisma.progressNote.deleteMany({ where: { clinicId } });
  await prisma.session.deleteMany({ where: { clinicId } });
  await prisma.appointment.deleteMany({ where: { clinicId } });
  await prisma.patientConsent.deleteMany({ where: { clinicId } });
  await prisma.patient.deleteMany({ where: { clinicId } });
  await prisma.user.deleteMany({ where: { clinicId } });
  await prisma.clinic.deleteMany({ where: { id: clinicId } });
}

afterEach(async () => {
  if (!hasDatabase) return;
  while (createdClinicIds.length > 0) {
    await cleanUpClinic(createdClinicIds.pop()!);
  }
});

/** One patient with a bit of everything, so erasure has something in every table. */
async function seedPatient(clinicId: string, userId: string, fullName: string, sessionCount: number) {
  const patient = await prisma.patient.create({
    data: { clinicId, fullName, phone: "+91 90000 00000", archivedAt: new Date() },
  });
  const keys: string[] = [];

  for (let index = 0; index < sessionCount; index += 1) {
    const session = await prisma.session.create({
      data: {
        clinicId,
        patientId: patient.id,
        startedAt: new Date(),
        visitType: "Follow-up",
        noteStatus: "finalized",
        finalNote: "Knee pain easing.",
      },
    });
    await prisma.progressNote.create({
      data: { clinicId, patientId: patient.id, sessionId: session.id, subjective: "Knee pain easing." },
    });
    await prisma.auditEvent.create({
      data: { clinicId, userId, sessionId: session.id, eventType: "noteFinalized" },
    });
    const pdfKey = `clinics/${clinicId}/exports/${session.id}/${randomUUID()}.pdf`;
    keys.push(pdfKey);
    await prisma.exportRecord.create({
      data: {
        clinicId,
        patientId: patient.id,
        sessionId: session.id,
        exportedByUserId: userId,
        action: "saved",
        type: "fullNote",
        format: "pdf",
        fileStorageKey: pdfKey,
      },
    });
    const audioKey = `clinics/${clinicId}/voice-uploads/${randomUUID()}/audio.m4a`;
    keys.push(audioKey);
    const uploadId = randomUUID();
    await prisma.voiceUpload.create({
      data: {
        clinicId,
        patientId: patient.id,
        uploadId,
        storageKey: audioKey,
        mimeType: "audio/m4a",
        fileSizeBytes: 1000,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await prisma.voiceJob.create({
      data: {
        clinicId,
        patientId: patient.id,
        sessionId: session.id,
        uploadId,
        storageKey: audioKey,
        transcriptText: "Knee pain easing.",
      },
    });
  }

  const appointment = await prisma.appointment.create({
    data: {
      clinicId,
      patientId: patient.id,
      patientNameSnapshot: fullName,
      scheduledAt: new Date(Date.now() + 86_400_000),
      durationMinutes: 30,
      status: "upcoming",
    },
  });
  await prisma.reminderDispatch.create({
    data: {
      clinicId,
      appointmentId: appointment.id,
      userId,
      patientName: fullName,
      scheduledAt: appointment.scheduledAt,
      dispatchAt: new Date(),
    },
  });
  await prisma.patientConsent.create({
    data: {
      clinicId,
      patientId: patient.id,
      type: "recording_ai_processing",
      status: "active",
      source: "clinician_confirmed_mobile",
      consentTextVersion: "v1-2026",
      consentedAt: new Date(),
    },
  });

  return { patient, keys };
}

async function countRows(clinicId: string, patientId: string) {
  const owned = { clinicId, patientId };
  return {
    patients: await prisma.patient.count({ where: { clinicId, id: patientId } }),
    sessions: await prisma.session.count({ where: owned }),
    notes: await prisma.progressNote.count({ where: owned }),
    exports: await prisma.exportRecord.count({ where: owned }),
    jobs: await prisma.voiceJob.count({ where: owned }),
    uploads: await prisma.voiceUpload.count({ where: owned }),
    appointments: await prisma.appointment.count({ where: owned }),
    consents: await prisma.patientConsent.count({ where: owned }),
  };
}

describe.runIf(hasDatabase)("erasePatient (PostgreSQL)", () => {
  it("deletes the patient, every record and file about them, and nothing of anyone else", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const clinicId = `erasure-${randomUUID()}`;
    createdClinicIds.push(clinicId);
    await prisma.clinic.create({ data: { id: clinicId, name: "Erasure test clinic" } });
    const user = await prisma.user.create({
      data: {
        clinicId,
        email: `${clinicId}@example.com`,
        passwordHash: "x",
        firstName: "Test",
        lastName: "Clinician",
      },
    });

    // More sessions than one batch of 200 rows would be overkill here; three
    // is enough to prove every table and file is reached.
    const target = await seedPatient(clinicId, user.id, "Asha  Rao", 3);
    const other = await seedPatient(clinicId, user.id, "Ravi Kumar", 1);
    const deleted: string[] = [];

    const result = await erasePatient(
      { clinicId, patientId: target.patient.id, confirmFullName: " asha rao " },
      { deleteFile: async (key) => void deleted.push(key) },
    );

    expect(result).toEqual({
      sessions: 3,
      notes: 3,
      recordings: 3,
      exports: 3,
      appointments: 1,
      consents: 1,
      files: 6,
    });
    expect(deleted.sort()).toEqual([...target.keys].sort());
    expect(await countRows(clinicId, target.patient.id)).toEqual({
      patients: 0,
      sessions: 0,
      notes: 0,
      exports: 0,
      jobs: 0,
      uploads: 0,
      appointments: 0,
      consents: 0,
    });
    expect(await prisma.auditEvent.count({ where: { clinicId } })).toBe(1);
    expect(await prisma.reminderDispatch.count({ where: { clinicId } })).toBe(1);

    // The other patient is untouched.
    expect(await countRows(clinicId, other.patient.id)).toMatchObject({
      patients: 1,
      sessions: 1,
      notes: 1,
      exports: 1,
      jobs: 1,
      uploads: 1,
      appointments: 1,
      consents: 1,
    });
  });

  it("finishes the job when run again after stopping halfway", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const clinicId = `erasure-${randomUUID()}`;
    createdClinicIds.push(clinicId);
    await prisma.clinic.create({ data: { id: clinicId, name: "Erasure test clinic" } });
    const user = await prisma.user.create({
      data: { clinicId, email: `${clinicId}@example.com`, passwordHash: "x", firstName: "T", lastName: "C" },
    });
    const target = await seedPatient(clinicId, user.id, "Asha Rao", 2);

    // The file store fails on the third file: the run stops with an error.
    let calls = 0;
    await expect(
      erasePatient(
        { clinicId, patientId: target.patient.id, confirmFullName: "Asha Rao" },
        {
          deleteFile: async () => {
            calls += 1;
            if (calls === 3) throw new Error("S3 unavailable");
          },
        },
      ),
    ).rejects.toThrow("S3 unavailable");

    const retry = await erasePatient(
      { clinicId, patientId: target.patient.id, confirmFullName: "Asha Rao" },
      { deleteFile: async () => undefined },
    );
    expect(retry.sessions).toBe(2);
    expect((await countRows(clinicId, target.patient.id)).patients).toBe(0);
  });
});
