import * as Clipboard from "expo-clipboard";
import * as FileSystem from "expo-file-system/legacy";
import { Share } from "react-native";
import { printToFileAsync } from "expo-print";
import { shareAsync } from "expo-sharing";

import type { CreateExportRecordRequest, ExportRecordResponse } from "../../../shared/contracts/exports";
import type { NoteStatus } from "../../../shared/contracts/sessions";
import {
  buildFullNoteExportHtml,
  buildPatientSummaryExportHtml,
} from "./exportTemplates";

type FullNoteSections = {
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
};

type RecordExportAction = (input: {
  patientId: string;
  sessionId: string;
  action: CreateExportRecordRequest["action"];
  type: CreateExportRecordRequest["type"];
  format: CreateExportRecordRequest["format"];
}) => Promise<ExportRecordResponse>;

// The share sheet has already opened by the time this runs, so a failed audit
// record (for example an older backend that does not know "share_opened") must
// never stop the share or show the clinician an error.
async function recordShareOpened(
  recordExportAction: RecordExportAction,
  record: Parameters<RecordExportAction>[0],
): Promise<void> {
  try {
    await recordExportAction(record);
  } catch {
    // Deliberately ignored.
  }
}

type FullNoteExportInput = {
  patientId: string;
  sessionId: string;
  noteStatus: NoteStatus;
  finalNote: string;
  patientName: string;
  patientDateOfBirth: string;
  patientRecordId?: string;
  visitDate: string;
  visitType: string;
  clinicianName: string;
  clinicianLicense: string;
  sections: FullNoteSections;
  recordExportAction: RecordExportAction;
};

type PatientSummaryExportInput = {
  patientId: string;
  sessionId: string;
  noteStatus: NoteStatus;
  patientName: string;
  visitDate: string;
  patientSummary: string;
  recordExportAction: RecordExportAction;
};

const CLIPBOARD_CLEAR_DELAY_MS = 120000;

function assertFinalized(noteStatus: NoteStatus): void {
  if (noteStatus !== "finalized") {
    throw new Error("Only finalized notes can be exported");
  }
}

async function renderPdf(html: string): Promise<string> {
  const printed = await printToFileAsync({ html });
  return printed.uri;
}

function initialsOf(patientName: string): string {
  const letters = patientName
    .split(/\s+/)
    .map((part) => part.replace(/[^\p{L}]/gu, "")[0] ?? "")
    .join("")
    .toUpperCase();
  return letters || "Patient";
}

function visitDay(visitDate: string): string {
  const isoStart = /^\d{4}-\d{2}-\d{2}/.exec(visitDate);
  if (isoStart) {
    return isoStart[0];
  }
  const parsed = new Date(visitDate);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const dd = String(parsed.getDate()).padStart(2, "0");
  return `${parsed.getFullYear()}-${mm}-${dd}`;
}

/** "Note - AL - 2026-11-14.pdf": initials only, so a shared file does not carry the full name. */
export function exportFileName(kind: "Note" | "Summary", patientName: string, visitDate: string): string {
  const day = visitDay(visitDate);
  return `${kind} - ${initialsOf(patientName)}${day ? ` - ${day}` : ""}.pdf`;
}

/** Opens the share sheet on a copy with a readable name, then removes the copy. */
async function shareNamedPdf(fileUri: string, fileName: string): Promise<void> {
  const cacheDirectory = FileSystem.cacheDirectory;
  if (!cacheDirectory) {
    await shareAsync(fileUri);
    return;
  }
  const namedUri = `${cacheDirectory}${fileName}`;
  await FileSystem.copyAsync({ from: fileUri, to: namedUri });
  try {
    await shareAsync(namedUri);
  } finally {
    await cleanupFile(namedUri);
  }
}

async function cleanupFile(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/**
 * Saved PDFs hold patient notes, and nothing in the app opens them again
 * (the record of the export is on the server). Keeping them for a week
 * covers a re-share; after that they are deleted, so a lost tablet holds as
 * little patient data as possible.
 */
export const SAVED_PDF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function savedPdfDirectory(): string | null {
  const documentDirectory = FileSystem.documentDirectory;
  return documentDirectory ? `${documentDirectory}Physio Note Finisher` : null;
}

/** Saved-at time: from the file name (export-<session>-<ms>.pdf), else the file's own time. */
async function savedAtMs(uri: string, name: string): Promise<number | null> {
  const fromName = /-(\d{13})\.pdf$/.exec(name);
  if (fromName) {
    return Number(fromName[1]);
  }
  const info = await FileSystem.getInfoAsync(uri);
  return info.exists && typeof info.modificationTime === "number" ? info.modificationTime * 1000 : null;
}

/** Deletes saved PDFs older than a week. Returns how many it deleted; never throws. */
export async function pruneSavedPdfs(nowMs = Date.now()): Promise<number> {
  try {
    const directory = savedPdfDirectory();
    if (!directory || !(await FileSystem.getInfoAsync(directory)).exists) {
      return 0;
    }
    let deleted = 0;
    for (const name of await FileSystem.readDirectoryAsync(directory)) {
      const uri = `${directory}/${name}`;
      const savedAt = await savedAtMs(uri, name);
      if (savedAt !== null && nowMs - savedAt > SAVED_PDF_MAX_AGE_MS) {
        await cleanupFile(uri);
        deleted += 1;
      }
    }
    return deleted;
  } catch {
    return 0;
  }
}

async function persistPdfToDevice(uri: string, sessionId: string): Promise<void> {
  const exportDirectory = savedPdfDirectory();
  if (!exportDirectory) {
    throw new Error("Document directory unavailable");
  }

  const exportFileUri = `${exportDirectory}/export-${sessionId}-${Date.now()}.pdf`;

  await FileSystem.makeDirectoryAsync(exportDirectory, { intermediates: true });
  await FileSystem.copyAsync({ from: uri, to: exportFileUri });
  await pruneSavedPdfs();
}

type CopyFinalNoteInput = {
  finalNote: string;
  patientId: string;
  sessionId: string;
  recordExportAction: RecordExportAction;
};

export async function copyFinalNote(input: CopyFinalNoteInput): Promise<string> {
  await Clipboard.setStringAsync(input.finalNote);
  setTimeout(() => {
    void Clipboard.getStringAsync().then((value) => {
      if (value === input.finalNote) {
        return Clipboard.setStringAsync("");
      }
      return undefined;
    });
  }, CLIPBOARD_CLEAR_DELAY_MS);
  await input.recordExportAction({
    patientId: input.patientId,
    sessionId: input.sessionId,
    action: "copied",
    type: "fullNote",
    format: "text",
  });
  return input.finalNote;
}

export async function saveFullNotePdfToRecord(input: FullNoteExportInput): Promise<string> {
  assertFinalized(input.noteStatus);

  const html = buildFullNoteExportHtml({
    patientName: input.patientName,
    patientDateOfBirth: input.patientDateOfBirth,
    ...(input.patientRecordId ? { patientRecordId: input.patientRecordId } : {}),
    visitDate: input.visitDate,
    visitType: input.visitType,
    clinicianName: input.clinicianName,
    clinicianLicense: input.clinicianLicense,
    sections: input.sections,
    finalNote: input.finalNote,
  });
  const fileUri = await renderPdf(html);

  try {
    await persistPdfToDevice(fileUri, input.sessionId);
    await input.recordExportAction({
      patientId: input.patientId,
      sessionId: input.sessionId,
      action: "saved",
      type: "fullNote",
      format: "pdf",
    });
  } finally {
    await cleanupFile(fileUri);
  }

  return fileUri;
}

export async function shareFullNotePdf(input: FullNoteExportInput): Promise<string> {
  assertFinalized(input.noteStatus);

  const html = buildFullNoteExportHtml({
    patientName: input.patientName,
    patientDateOfBirth: input.patientDateOfBirth,
    ...(input.patientRecordId ? { patientRecordId: input.patientRecordId } : {}),
    visitDate: input.visitDate,
    visitType: input.visitType,
    clinicianName: input.clinicianName,
    clinicianLicense: input.clinicianLicense,
    sections: input.sections,
    finalNote: input.finalNote,
  });
  const fileUri = await renderPdf(html);

  try {
    await shareNamedPdf(fileUri, exportFileName("Note", input.patientName, input.visitDate));
    // expo-sharing resolves on both sending and dismissal and the platform gives no
    // reliable cancel signal, so record that the sheet was opened, never "shared".
    await recordShareOpened(input.recordExportAction, {
      patientId: input.patientId,
      sessionId: input.sessionId,
      action: "share_opened",
      type: "fullNote",
      format: "pdf",
    });
  } finally {
    await cleanupFile(fileUri);
  }

  return fileUri;
}

export async function sharePatientSummaryText(input: PatientSummaryExportInput): Promise<string> {
  assertFinalized(input.noteStatus);

  const result = await Share.share({
    message: input.patientSummary,
  });

  if (result.action === Share.sharedAction) {
    await recordShareOpened(input.recordExportAction, {
      patientId: input.patientId,
      sessionId: input.sessionId,
      action: "share_opened",
      type: "patientSummary",
      format: "text",
    });
  }

  return input.patientSummary;
}

export async function sharePatientSummaryPdf(input: PatientSummaryExportInput): Promise<string> {
  assertFinalized(input.noteStatus);

  const html = buildPatientSummaryExportHtml({
    patientName: input.patientName,
    visitDate: input.visitDate,
    patientSummary: input.patientSummary,
  });
  const fileUri = await renderPdf(html);

  try {
    await shareNamedPdf(fileUri, exportFileName("Summary", input.patientName, input.visitDate));
    // See shareFullNotePdf: the sheet was opened, delivery is unknown.
    await recordShareOpened(input.recordExportAction, {
      patientId: input.patientId,
      sessionId: input.sessionId,
      action: "share_opened",
      type: "patientSummary",
      format: "pdf",
    });
  } finally {
    await cleanupFile(fileUri);
  }

  return fileUri;
}
