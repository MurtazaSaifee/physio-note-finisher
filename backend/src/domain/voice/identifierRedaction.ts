/**
 * Strips who the patient is from text before it goes to a language model.
 * A SOAP note needs the story, not the name, phone number or Aadhaar, so the
 * model never sees them (DPDP data minimisation). Two sources:
 *
 * - what the patient record knows (name, phone, email, address), matched exactly;
 * - patterns for what it can't know: other people named with an honorific or
 *   a relation ("Dr. Anil Joshi", "his wife Kavita"), Indian mobile numbers,
 *   emails, Aadhaar, ABHA and PAN numbers, "lives at ..." addresses.
 *
 * Test names that are surnames (Phalen's, Lachman, Thomas test) are kept.
 */

import type { ClinicalNoteProvider, PatientSummaryProvider } from "./providers/providerTypes.js";

export type KnownIdentifiers = {
  names?: string[];
  phones?: string[];
  emails?: string[];
  addresses?: string[];
};

const PATIENT = "the patient";
const NAME = "[name]";
const PHONE = "[phone]";
const EMAIL = "[email]";
const ID_NUMBER = "[id number]";
const ADDRESS = "[address]";

const HONORIFIC = String.raw`(?:Mr|Mrs|Ms|Miss|Dr|Shri|Smt|Kumari|Master)\.?`;
const RELATION = String.raw`(?:wife|husband|son|daughter|mother|father|brother|sister|friend|coach|parent|guardian)`;
const PROPER = String.raw`[A-Z][a-z]+(?:[-'][A-Z]?[a-z]+)?`;

/** Surnames that name physiotherapy tests; kept when they name the test. */
const EPONYMS = new Set([
  "adson", "allen", "apley", "babinski", "cozen", "ely", "finkelstein", "gaenslen", "hawkins", "hoffmann",
  "homans", "jobe", "kemp", "kennedy", "lachman", "maudsley", "mcmurray", "mills", "neer", "noble", "ober",
  "patrick", "phalen", "roos", "simmonds", "speed", "spurling", "thessaly", "thomas", "thompson", "tinel",
  "trendelenburg", "wells", "wright", "yergason",
]);
const TEST_WORDS = String.raw`(?:['’]s\b|\s+(?:test|sign|manoeuvre|maneuver|position|rule|score)\b)`;

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const digitsOf = (value: string) => value.replace(/\D/g, "");

/** A run of digits with optional spaces, hyphens and +, as phone numbers are written. */
function digitPattern(digits: string): RegExp {
  return new RegExp(String.raw`(?<!\d)${digits.split("").map(escape).join(String.raw`[\s()+-]*`)}(?!\d)`, "g");
}

function redactKnown(text: string, known: KnownIdentifiers): string {
  let out = text;
  for (const email of known.emails ?? []) if (email.trim()) out = out.replace(new RegExp(escape(email.trim()), "gi"), EMAIL);
  for (const phone of known.phones ?? []) {
    const digits = digitsOf(phone);
    // Last 10 digits: the record may hold +91, the dictation may not.
    if (digits.length >= 8) out = out.replace(digitPattern(digits.slice(-10)), PHONE);
  }
  for (const address of known.addresses ?? []) {
    if (address.trim().length >= 6) out = out.replace(new RegExp(escape(address.trim()), "gi"), ADDRESS);
  }
  for (const name of known.names ?? []) {
    const full = name.trim();
    if (!full) continue;
    out = out.replace(new RegExp(String.raw`(?:\b${HONORIFIC}\s+)?\b${escape(full)}\b`, "gi"), PATIENT);
    for (const part of full.split(/\s+/).filter((piece) => piece.length >= 3)) {
      const keepTest = EPONYMS.has(part.toLowerCase()) ? `(?!${TEST_WORDS})` : "";
      out = out.replace(new RegExp(String.raw`(?:\b${HONORIFIC}\s+)?\b${escape(part)}\b${keepTest}`, "gi"), PATIENT);
    }
  }
  return out;
}

const PATTERNS: Array<[RegExp, string]> = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, EMAIL],
  // ABHA before Aadhaar and phones: 14 digits, written 2-4-4-4.
  [/(?<!\d)\d{2}[\s-]\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)|(?<!\d)\d{14}(?!\d)/g, ID_NUMBER],
  // Aadhaar: 12 digits, usually 4-4-4.
  [/(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)|(?<!\d)\d{12}(?!\d)/g, ID_NUMBER],
  // PAN: AAAAA9999A.
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, ID_NUMBER],
  // Indian mobile: optional +91 or 0, then 10 digits starting 6-9.
  [/(?:\+91[\s-]*|(?<!\d)0)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, PHONE],
];

function redactPatterns(text: string): string {
  let out = text;
  for (const [pattern, label] of PATTERNS) out = out.replace(pattern, label);
  out = out.replace(/\b(lives at|lives in|resides at|address(?: is)?:?)\s+[^.\n]+/gi, (_match, lead: string) => `${lead} ${ADDRESS}`);
  // "Dr. Anil Joshi", "Mrs Sunita Deshpande": the honorific stays, the name goes.
  out = out.replace(new RegExp(String.raw`\b(${HONORIFIC})\s+${PROPER}(?:\s+${PROPER})?`, "g"), (_match, title: string) => `${title} ${NAME}`);
  // "his wife Kavita", "her son Rohan": the relation stays.
  out = out.replace(new RegExp(String.raw`\b(${RELATION})\s+(${PROPER})\b`, "gi"), (match, relation: string, name: string) =>
    /^[A-Z]/.test(name) && !EPONYMS.has(name.toLowerCase()) ? `${relation} ${NAME}` : match,
  );
  return out;
}

export function redactIdentifiers(text: string, known: KnownIdentifiers = {}): string {
  return redactPatterns(redactKnown(text, known));
}

type SoapSections = { subjective: string; objective: string; assessment: string; plan: string };

function redactSections<T extends Partial<Record<keyof SoapSections, string | null>>>(sections: T, known: KnownIdentifiers): T {
  return Object.fromEntries(
    Object.entries(sections).map(([key, value]) => [key, typeof value === "string" ? redactIdentifiers(value, known) : value]),
  ) as T;
}

/**
 * Wraps the model providers so nothing that identifies the patient leaves
 * the server: the dictation, previous notes and a redraft's current note are
 * redacted, and knownIdentifiers itself is never passed on.
 */
export function withIdentifierRedaction<P extends { clinicalNoteProvider?: ClinicalNoteProvider | undefined; patientSummaryProvider?: PatientSummaryProvider | undefined }>(
  providers: P,
): P {
  const { clinicalNoteProvider: note, patientSummaryProvider: summary } = providers;
  return {
    ...providers,
    ...(note
      ? {
          clinicalNoteProvider: {
            generateSoapDraft: ({ knownIdentifiers = {}, ...input }) => {
              const redact = (text: string) => redactIdentifiers(text, knownIdentifiers);
              return note.generateSoapDraft({
                ...input,
                transcript: redact(input.transcript),
                ...(input.correctedTranscript !== undefined ? { correctedTranscript: redact(input.correctedTranscript) } : {}),
                ...(input.priorNotes ? { priorNotes: input.priorNotes.map((prior) => redactSections(prior, knownIdentifiers)) } : {}),
                ...(input.regenerate
                  ? {
                      regenerate: {
                        ...input.regenerate,
                        currentSections: redactSections(input.regenerate.currentSections, knownIdentifiers),
                        ...(input.regenerate.hint !== undefined ? { hint: redact(input.regenerate.hint) } : {}),
                      },
                    }
                  : {}),
              });
            },
          },
        }
      : {}),
    ...(summary
      ? {
          patientSummaryProvider: {
            generatePatientSummary: (input) =>
              summary.generatePatientSummary({ ...input, validatedSoap: redactSections(input.validatedSoap, {}) }),
          },
        }
      : {}),
  };
}
