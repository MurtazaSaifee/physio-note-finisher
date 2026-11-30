import { z } from "zod";

import type { ClinicalNoteProvider, GenerateSoapInput, SoapNoteDraft } from "./providerTypes.js";
import { SarvamLlmError, isRetryableHttpStatus, buildRouteSafeErrorMessage } from "./providerErrors.js";
import { buildSarvamHeaders, parseSarvamApiErrorDetails, readUsage, SARVAM_V1_CHAT_URL, withoutThinking, type LlmUsage } from "./sarvamApi.js";
import { buildSoapSystemPrompt, buildSoapUserPrompt } from "../prompts/soapPrompt.js";


const SARVAM_MODEL = "sarvam-105b";
const SARVAM_TEMPERATURE = 0.2;

const OBJECTIVE_HEADINGS = [
  "Observation",
  "Palpation",
  "Range of motion",
  "Strength",
  "Special tests",
  "Neurological screen",
  "Referred-pain screen",
  "Function",
  "Outcome measure",
] as const;

const examFindingSchema = z.object({
  heading: z.enum(OBJECTIVE_HEADINGS),
  item: z.string().max(200),
  result: z.string().max(200),
});

type ExamFinding = z.infer<typeof examFindingSchema>;

const soapNoteDraftSchema = z.object({
  examFindings: z.array(examFindingSchema).max(40).optional(),
  subjective: z.string().max(8000),
  objective: z.string().max(8000),
  assessment: z.string().max(8000),
  plan: z.string().max(8000),
  metadata: z.object({
    language: z.string().max(80).optional(),
    confidence: z.enum(["high", "medium", "low"]).optional(),
    missingInformation: z.array(z.string().max(500)).max(50).optional(),
    requiresClinicianReview: z.boolean().optional(),
  }).strict().optional(),
}).strict();

const soapResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "soap_note_draft",
    description: "Structured SOAP note draft for physiotherapy clinician review",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["examFindings", "subjective", "objective", "assessment", "plan"],
      properties: {
        examFindings: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["heading", "item", "result"],
            properties: {
              heading: { type: "string", enum: OBJECTIVE_HEADINGS },
              item: { type: "string" },
              result: { type: "string" },
            },
          },
        },
        subjective: { type: "string" },
        objective: { type: "string" },
        assessment: { type: "string" },
        plan: { type: "string" },
        metadata: {
          type: "object",
          additionalProperties: false,
          properties: {
            language: { type: "string" },
            confidence: {
              type: "string",
              enum: ["high", "medium", "low"],
            },
            missingInformation: {
              type: "array",
              items: { type: "string" },
            },
            requiresClinicianReview: { type: "boolean" },
          },
        },
      },
    },
  },
} as const;

/** null turns reasoning off on /v1; "none" does on /v2. */
type ReasoningEffort = "none" | "low" | "medium" | "high" | null;

type SarvamClinicalNoteProviderOptions = {
  model?: string;
  temperature?: number;
  /** Called after every model call (retries included), with its tokens and time. */
  onUsage?: (usage: LlmUsage) => void;
  /** Defaults to Sarvam /v1, which serves only sarvam-105b; other models need SARVAM_V2_CHAT_URL. */
  chatUrl?: string;
  /** Lets the model think before writing; null turns reasoning off. */
  reasoningEffort?: ReasoningEffort;
};

// Reasoning tokens count against max_tokens, so leave room for both.
const SARVAM_MAX_TOKENS = 8192;
const SARVAM_REASONING_EFFORT: ReasoningEffort = null;

/**
 * "Contributing factors: none mentioned." and similar lines carry no
 * information, and the model writes them however the prompt asks it not to.
 * Drop any labelled line whose value is only an absence.
 */
const EMPTY_LABELLED_LINE =
  /^[ \t]*[-*]?[ \t]*[A-Za-z][A-Za-z /()-]{0,40}:[ \t]*(none|nil|n\/a|not (mentioned|documented|reported|noted|stated)|none (mentioned|documented|reported|noted|stated|identified))\.?[ \t]*$/gim;

export function dropEmptyLabelledLines(text: string): string {
  return text.replace(EMPTY_LABELLED_LINE, "").replace(/\n{2,}/g, "\n").trim();
}

/**
 * Drops the blank "___" items under a heading ("Special tests"), and the
 * heading once nothing is left under it. A result the clinician dictated or
 * filled in is never dropped.
 */
function withoutBlankSection(objective: string, heading: RegExp, keep: (line: string) => boolean = () => false): string {
  const kept: string[] = [];
  let inSection = false;
  let pendingHeading: string | null = null;
  for (const line of objective.split("\n")) {
    if (heading.test(line.trim())) {
      inSection = true;
      pendingHeading = line;
    } else if (inSection && /^\s*-/.test(line)) {
      if (/_{3,}/.test(line) && !keep(line)) continue;
      if (pendingHeading !== null) kept.push(pendingHeading);
      pendingHeading = null;
      kept.push(line);
    } else {
      inSection = false;
      pendingHeading = null;
      kept.push(line);
    }
  }
  return kept.join("\n").trim();
}

const URGENT_REFERRAL = /refer|emergency department/i;
const URGENT_TIMING = /urgent|emergency|immediate|same[- ]day|today/i;
// Tests that load or move the spine to provoke symptoms: Spurling's in a
// compressed cord, slump in a vertebral fracture.
const PROVOCATIVE_TEST = /spurling|slump|quadrant|distraction|\btraction|compression test/i;

/**
 * A red-flag note holds only the urgent screen that supports the referral.
 * All treatment waits, so a baseline outcome measure has nothing to measure,
 * and moving the area (range of motion, the referred-pain screen) can harm a
 * fracture or a compressed cord. The model adds them anyway in many runs.
 * Nerve tests stay wherever they were filed, except those that provoke
 * symptoms by loading the spine (PROVOCATIVE_TEST).
 */
export function withUrgentScreenOnly(objective: string, plan: string): string {
  const firstLine = plan.trim().split("\n")[0] ?? "";
  if (!URGENT_REFERRAL.test(firstLine) || !URGENT_TIMING.test(firstLine)) return objective;
  const nerveTest = (line: string) => NERVE_TEST.test(line);
  const screened = [/^outcome measures?:?$/i, /^range of motion:?$/i, /^referred-pain screen:?$/i].reduce(
    (text, heading) => withoutBlankSection(text, heading, nerveTest),
    objective,
  );
  return screened
    .split("\n")
    .filter((line) => !(/_{3,}/.test(line) && PROVOCATIVE_TEST.test(line)))
    .join("\n");
}

// Words that say nothing about which test a result belongs to: body
// regions, sides, and the generic parts of test names.
const GENERIC_LABEL_WORDS = new Set([
  "test", "tests", "sign", "grade", "range", "motion", "strength", "score", "scale", "left", "right", "both",
  "active", "passive", "knee", "shoulder", "elbow", "ankle", "foot", "wrist", "hand", "neck", "back", "spine",
  "lumbar", "cervical", "thoracic", "thigh", "calf", "general",
]);
const UNIT_WORDS = new Set(["deg", "degrees", "out", "of", "and", "to", "cm", "kg", "sec", "secs", "seconds", "reps"]);
// Results that could belong to any test, so the test itself must have been dictated.
const BARE_RESULTS =
  /^(no|yes|nil|none|normal|negative|positive|present|absent|tender|non-?tender|mild|moderate|severe|full|reduced|limited|intact|painful|pain[- ]free|equal|symmetrical|\+|-)$/i;

const stem = (word: string) => word.slice(0, 4);

/**
 * The note may only report results the clinician dictated (or, on a redraft,
 * filled in). The model sometimes writes one anyway: "Lachman test: no" for a
 * test it was told to leave out, which the patient summary then reported as
 * "the special tests were negative". Each result in a filled-in Objective
 * item must appear in the dictation (every word and number), and a bare
 * "negative" or "tender" also needs the test named there; otherwise the item
 * goes back to "___". Hints beside a blank ("___ / 100", "(tender/non-tender)")
 * are not results.
 */
export function withoutUndictatedResults(objective: string, source: string): string {
  const text = source.toLowerCase();
  const inSource = (word: string) => text.includes(stem(word));
  return objective
    .split("\n")
    .map((line) => {
      const item = line.match(/^(\s*-\s*)([^:]+):(.*)$/);
      if (!item) return line;
      const [, prefix, label, value] = item as unknown as [string, string, string, string];
      const pieces = value
        .replace(/\([^)]*\)/g, " ")
        .split(/[/,;]/)
        .map((piece) => piece.replace(/\b[RL]\b:?/g, " ").trim());
      const results = pieces.filter(
        (piece, index) =>
          piece &&
          !/_{3,}/.test(piece) &&
          // the "100" of "___ / 100" is a scale, not a result
          !(/^\d+$/.test(piece) && index > 0 && /_{3,}/.test(pieces[index - 1] ?? "")),
      );
      if (results.length === 0) return line;
      const labelDictated = (label.toLowerCase().replace(/\([^)]*\)/g, " ").match(/[a-z]{4,}/g) ?? [])
        .filter((word) => !GENERIC_LABEL_WORDS.has(word))
        .some(inSource);
      const dictated = results.every((piece) => {
        const words = (piece.toLowerCase().match(/[a-z]+/g) ?? []).filter((word) => !UNIT_WORDS.has(word));
        const numbers = piece.match(/\d+(?:\.\d+)?/g) ?? [];
        const found =
          words.every(inSource) &&
          numbers.every((number) => new RegExp(`(^|[^0-9.])${number}($|[^0-9])`).test(text));
        return found && (labelDictated || !BARE_RESULTS.test(piece));
      });
      if (dictated) return line;
      return `${prefix}${label}: ${/R\/L|L\/R/.test(label) ? "___ / ___" : "___"}`;
    })
    .join("\n");
}

const SIDE_MARKERS = /R\/L|L\/R|\b[RL]\b|\bboth\b|\beach\b|\bbilateral/i;
// One result only: the spine, the whole body, or a side already named.
const ONE_RESULT = /\b(left|right|lumbar|cervical|thoracic|spine|spinal|neck|trunk|gait|posture|general|bladder|bowel|saddle|weight|wound|chair|stand|stairs?|walk\w*|transfers?|mobility)\b/i;

/**
 * "Knee flexion (deg): ___ / ___" leaves the clinician guessing what the
 * blanks are. Label a pair "R/L" (a longer unlabelled run becomes a pair);
 * give an item that has one result (the spine, gait, a named side) one blank.
 */
export function withSidesLabelled(objective: string): string {
  return objective
    .split("\n")
    .map((line) => {
      const item = line.match(/^(\s*-\s*)([^:]+):(.*)$/);
      if (!item) return line;
      const [, prefix, label, value] = item as unknown as [string, string, string, string];
      // "___ / ___", or a longer run like "___ / ___ / ___" with nothing to say what each is
      const run = /_{3,}(?:\s*\/\s*_{3,})+/;
      if (!run.test(value)) return line;
      if (SIDE_MARKERS.test(line) || /[/,]|\band\b/i.test(label)) return line;
      if (ONE_RESULT.test(label)) return `${prefix}${label}:${value.replace(run, "___")}`;
      return `${prefix}${label.trimEnd()} R/L:${value.replace(run, "___ / ___")}`;
    })
    .join("\n");
}

const JOINT_RANGE = /range of motion|rotation|\bflexion\b|\bextension\b/i;
const NERVE_TEST = /slr|straight leg|slump|ulnt|neural|reflex|myotome|dermatome|sensation/i;

/**
 * The hip or neck screen for referred pain is joint range, not a nerve test,
 * but the model files it under "Neurological screen". Move such items to
 * "Referred-pain screen", right after the neurological screen.
 */
export function withReferredScreenSeparate(objective: string): string {
  const lines = objective.split("\n");
  const moved: string[] = [];
  const kept: string[] = [];
  let heading = "";
  let neuroEnd = -1;
  for (const line of lines) {
    if (!/^\s*-/.test(line) && line.trim()) heading = line.trim().replace(/:$/, "").toLowerCase();
    if (heading === "neurological screen" && /^\s*-/.test(line) && JOINT_RANGE.test(line) && !NERVE_TEST.test(line)) {
      moved.push(line);
      continue;
    }
    kept.push(line);
    if (heading === "neurological screen") neuroEnd = kept.length;
  }
  if (moved.length === 0) return objective;
  // Drop a neurological heading the move left empty.
  const neuroStart = kept.findIndex((line) => line.trim().replace(/:$/, "").toLowerCase() === "neurological screen");
  if (neuroStart === neuroEnd - 1) {
    kept.splice(neuroStart, 1);
    neuroEnd -= 1;
  }
  const referred = kept.findIndex((line) => line.trim().replace(/:$/, "").toLowerCase() === "referred-pain screen");
  if (referred >= 0) {
    let end = referred + 1;
    while (end < kept.length && /^\s*-/.test(kept[end]!)) end++;
    kept.splice(end, 0, ...moved);
  } else {
    kept.splice(neuroEnd, 0, "Referred-pain screen", ...moved);
  }
  return kept.join("\n");
}

/**
 * Homans' sign is unreliable for a clot and is no longer recommended; the
 * prompt forbids it, but a DVT note still listed it in 1 of 3 runs.
 */
export function withoutDiscouragedTests(objective: string): string {
  return objective
    .split("\n")
    .filter((line) => !/^\s*-.*\bhom[ae]n'?s?\b/i.test(line))
    .join("\n");
}

// "2. Urgent referral today to ..." but not "6. Review in 1 week; refer urgently if ..."
const URGENT_REFERRAL_ITEM = /^\s*\d+\.\s*(urgent|emergency|immediate|same[- ]day)\b[^.;:]{0,20}\brefer/i;

/**
 * A red flag puts the urgent referral first, so the clinician reads it before
 * anything else. The model sometimes writes it as item 2 after education.
 */
export function withUrgentReferralFirst(plan: string): string {
  const lines = plan.split("\n");
  const index = lines.findIndex((line) => URGENT_REFERRAL_ITEM.test(line));
  const first = lines.findIndex((line) => /^\s*\d+\./.test(line));
  if (index <= first || first === -1) return plan;
  const [referral] = lines.splice(index, 1);
  lines.splice(first, 0, referral!);
  let number = 0;
  return lines.map((line) => line.replace(/^(\s*)\d+\./, (_, space: string) => `${space}${++number}.`)).join("\n");
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const SURGERY = "(?:repair|reconstruction|replacement|arthroplasty|arthroscop\\w*|surgery|operation|fixation)";
const TIME = "(\\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\s+(days?|weeks?|months?)";
// "four weeks after rotator cuff repair", "ACL reconstruction ten days ago"
const TIME_AFTER_SURGERY = new RegExp(`\\b${TIME}\\s+(?:after|post|following)\\b[^.]{0,40}?\\b${SURGERY}`, "gi");
const SURGERY_TIME_AGO = new RegExp(`\\b${SURGERY}\\b[^.]{0,40}?\\b${TIME}\\s+ago\\b`, "gi");

export function withinTwelveWeeksOfSurgery(transcript: string): boolean {
  const matches = [...transcript.matchAll(TIME_AFTER_SURGERY), ...transcript.matchAll(SURGERY_TIME_AGO)];
  return matches.some((match) => {
    const amount = Number(match[1]) || NUMBER_WORDS[match[1]!.toLowerCase()] || 0;
    const unit = match[2]!.toLowerCase();
    const weeks = unit.startsWith("day") ? amount / 7 : unit.startsWith("month") ? amount * 4.3 : amount;
    return weeks < 12;
  });
}

/**
 * Special tests load the tissue they test, which can tear a healing repair
 * or graft. The prompt forbids them in the healing phase, but a rotator cuff
 * repair at 4 weeks still got empty can and drop arm tests in 1 of 3 runs.
 */
export function withoutEarlyPostOpSpecialTests(objective: string, transcript: string): string {
  return withinTwelveWeeksOfSurgery(transcript) ? withoutBlankSection(objective, /^special tests:?$/i) : objective;
}

type ParsedDraft = { draft: SoapNoteDraft; examFindings: ExamFinding[] };

function parseSoapContent(raw: unknown, requestId: string | null): ParsedDraft {
  if (typeof raw !== "string") {
    throw new SarvamLlmError("LLM returned non-string content", "invalid_response", requestId, false);
  }

  const trimmed = withoutThinking(raw);
  if (!trimmed) {
    throw new SarvamLlmError("LLM returned empty content", "empty_response", requestId, true);
  }

  let jsonStr = trimmed;
  const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch?.[1]) {
    jsonStr = codeBlockMatch[1].trim();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new SarvamLlmError("LLM returned invalid JSON", "invalid_json", requestId, true);
  }

  const validated = soapNoteDraftSchema.safeParse(parsed);
  if (!validated.success) {
    throw new SarvamLlmError(
      `LLM JSON failed schema validation: ${validated.error.message}`,
      "invalid_json_shape",
      requestId,
      true,
    );
  }

  const { examFindings = [], subjective, objective, assessment, plan, metadata } = validated.data;

  const draft: SoapNoteDraft = {
    subjective,
    objective,
    assessment: dropEmptyLabelledLines(assessment),
    plan: dropEmptyLabelledLines(plan),
    ...(metadata
      ? {
          metadata: {
            ...(metadata.language ? { language: metadata.language } : {}),
            ...(metadata.confidence ? { confidence: metadata.confidence } : {}),
            ...(metadata.missingInformation ? { missingInformation: metadata.missingInformation } : {}),
            ...(metadata.requiresClinicianReview !== undefined
              ? { requiresClinicianReview: metadata.requiresClinicianReview }
              : {}),
          },
        }
      : {}),
  };
  return { draft, examFindings };
}

// Words that tell two Objective items apart. Sides, scales and the generic
// parts of test names do not; body regions do ("Hip flexion", "Knee flexion").
const ITEM_FILLER_WORDS = new Set(["test", "tests", "sign", "grade", "score", "scale", "left", "right", "both", "and", "the", "with", "deg"]);

const itemKeys = (label: string) =>
  new Set(
    (label.toLowerCase().replace(/\([^)]*\)/g, " ").match(/[a-z]{3,}/g) ?? [])
      .filter((word) => !ITEM_FILLER_WORDS.has(word))
      .map(stem),
  );

const contains = (outer: Set<string>, inner: Set<string>) => [...inner].every((key) => outer.has(key));

// Words too vague to name an item on their own.
const VAGUE_KEYS = new Set(
  ["tenderness", "swelling", "pain", "painful", "strength", "power", "range", "motion", "flexion", "extension", "rotation", "abduction", "adduction"].map(stem),
);

// "Medial joint line tenderness" and "Joint line tenderness" are one item, as
// are "Neer test" and "Neer impingement test"; "Tenderness" alone is too vague
// to match "Patellar tendon tenderness".
function sameItem(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  const specific = (keys: Set<string>) => keys.size >= 2 || ![...keys].some((key) => VAGUE_KEYS.has(key));
  return (contains(a, b) && (a.size === b.size || specific(b))) || (contains(b, a) && specific(a));
}

// {item: "Shoulder abduction", result: "Painful arc: 70-120 deg"} is the painful arc.
function asListed(finding: ExamFinding): ExamFinding {
  const named = finding.result.match(/^([^:]{3,60}):\s*(.+)$/);
  return named ? { ...finding, item: named[1]!.trim(), result: named[2]!.trim() } : finding;
}

/**
 * The model lists the dictated examination findings (examFindings) before it
 * writes the note, then now and then drops one from the Objective, asks for
 * it again with a blank ("- Joint line tenderness: ___") or mangles it ("4/5,
 * painful: ___ / ___"). Put each finding the Objective lacks under its
 * heading, in place of any blank item that asks for it.
 */
export function withDictatedFindings(objective: string, findings: ExamFinding[]): string {
  let lines = objective.split("\n");
  const labelKeys = (line: string) => itemKeys(line.match(/^\s*-\s*([^:]+):/)?.[1] ?? "");
  for (const listed of findings) {
    const finding = asListed(listed);
    const keys = itemKeys(finding.item);
    const result = finding.result.trim();
    if (keys.size === 0 || !result || /_{3,}/.test(result)) continue;
    lines = lines.filter((line) => !(/_{3,}/.test(line) && sameItem(labelKeys(line), keys)));
    if (lines.some((line) => /^\s*-/.test(line) && sameItem(labelKeys(line), keys))) continue;

    const entry = `- ${finding.item.trim()}: ${result}`;
    const headingIndex = (heading: string) =>
      lines.findIndex((line) => line.trim().replace(/:$/, "").toLowerCase() === heading.toLowerCase());
    const at = headingIndex(finding.heading);
    if (at >= 0) {
      let end = at + 1;
      while (end < lines.length && /^\s*-/.test(lines[end]!)) end++;
      lines.splice(end, 0, entry);
      continue;
    }
    const later = OBJECTIVE_HEADINGS.slice(OBJECTIVE_HEADINGS.indexOf(finding.heading) + 1)
      .map(headingIndex)
      .filter((index) => index >= 0);
    const before = later.length > 0 ? Math.min(...later) : lines.length;
    lines.splice(before, 0, finding.heading, entry);
  }
  return lines.join("\n").trim();
}

/**
 * Examination findings belong in the Objective, but the model often repeats
 * them in the Subjective as well ("- On examination: mild effusion, McMurray
 * negative"), so the clinician corrects a result in one place and not the
 * other. Drop a Subjective line that reports the examination or one of the
 * findings: it names the item and holds every word and number of the result.
 */
export function withoutRepeatedFindings(subjective: string, findings: ExamFinding[]): string {
  if (findings.length === 0) return subjective;
  const reportsFinding = (line: string) => {
    const text = line.toLowerCase();
    const words = new Set((text.match(/[a-z]{3,}/g) ?? []).map(stem));
    return findings.map(asListed).some((finding) => {
      const named = [...itemKeys(finding.item)].some((key) => words.has(key));
      const result = finding.result.toLowerCase();
      const resultWords = (result.match(/[a-z]{3,}/g) ?? []).filter((word) => !UNIT_WORDS.has(word)).map(stem);
      const numbers = result.match(/\d+(?:\.\d+)?/g) ?? [];
      return (
        named &&
        resultWords.length + numbers.length > 0 &&
        resultWords.every((word) => words.has(word)) &&
        numbers.every((number) => new RegExp(`(^|[^0-9.])${number}($|[^0-9])`).test(text))
      );
    });
  };
  return subjective
    .split("\n")
    .filter((line) => !(/^\s*-/.test(line) && (/\b(on )?examination\b|\bexamined\b/i.test(line) || reportsFinding(line))))
    .join("\n");
}

const HINDI_WORDS = /\b(hai|hain|mein|nahi|nahin|ka|ki|ke|ko|ho|tha|thi|raha|rahi|gaya|gayi|wala|waqt|pehle|baad)\b/gi;

/**
 * A Hinglish dictation is written up in English, but the model often keeps
 * the Hindi beside its translation: "Unable to sit cross-legged (paalthi maar
 * ke baithna)". Drop a bracket in the Subjective that holds a word copied
 * from the dictation and used nowhere else in the note. English glosses such
 * as "(thumb)" stay: the note uses those words outside the brackets too.
 */
export function withoutUntranslatedHindi(subjective: string, note: string, transcript: string): string {
  if ((transcript.match(HINDI_WORDS) ?? []).length < 2) return subjective;
  const dictated = new Set(transcript.toLowerCase().match(/[a-z]{3,}/g) ?? []);
  const used = new Set(note.replace(/\([^)]*\)/g, " ").toLowerCase().match(/[a-z]{3,}/g) ?? []);
  return subjective
    .replace(/\s*\(([^)]*)\)/g, (bracket, inside: string) =>
      (inside.toLowerCase().match(/[a-z]{3,}/g) ?? []).some((word) => dictated.has(word) && !used.has(word)) ? "" : bracket,
    );
}

/**
 * The safety nets run on every Objective the model writes, in this order:
 * dictated findings put back, invented results back to "___", only the urgent screen in a red-flag note, no
 * special tests in the healing phase, labelled R/L pairs, the referred-pain
 * screen out of the neurological screen, and no Homans' test.
 */
export function tidyObjective(
  objective: string,
  context: { plan: string; transcript: string; source: string; examFindings?: ExamFinding[] },
): string {
  const steps = [
    (text: string) => withDictatedFindings(text, context.examFindings ?? []),
    (text: string) => withoutUndictatedResults(text, context.source),
    (text: string) => withUrgentScreenOnly(text, context.plan),
    (text: string) => withoutEarlyPostOpSpecialTests(text, context.transcript),
    withSidesLabelled,
    withReferredScreenSeparate,
    withoutDiscouragedTests,
  ];
  return steps.reduce((text, step) => step(text), objective);
}

const MIN_OBJECTIVE_ITEMS = 5;

function objectiveItems(objective: string): number {
  return objective.split("\n").filter((line) => /^\s*-/.test(line)).length;
}

export function createSarvamClinicalNoteProvider(
  apiKey: string,
  options: SarvamClinicalNoteProviderOptions = {},
): ClinicalNoteProvider {
  const model = options.model ?? SARVAM_MODEL;
  const chatUrl = options.chatUrl ?? SARVAM_V1_CHAT_URL;
  const temperature = options.temperature ?? SARVAM_TEMPERATURE;
  const reasoningEffort =
    options.reasoningEffort === undefined ? SARVAM_REASONING_EFFORT : options.reasoningEffort;

  async function requestDraft(input: GenerateSoapInput): Promise<ParsedDraft> {
    const body = JSON.stringify({
      model,
      messages: [
        { role: "system", content: buildSoapSystemPrompt() },
        { role: "user", content: buildSoapUserPrompt(input) },
      ],
      reasoning_effort: reasoningEffort,
      response_format: soapResponseFormat,
      temperature,
      top_p: 1.0,
      max_tokens: SARVAM_MAX_TOKENS,
      stream: false,
    });

    const began = Date.now();
    let response: Response;
    try {
      response = await fetch(chatUrl, {
        method: "POST",
        redirect: "error",
        headers: buildSarvamHeaders(apiKey, {
          "Content-Type": "application/json",
        }),
        body,
      });
    } catch (err) {
      throw new SarvamLlmError(
        "Sarvam clinical note request failed",
        "network_error",
        null,
        true,
      );
    }

    if (!response.ok) {
      const errorDetails = await parseSarvamApiErrorDetails(response);
      throw new SarvamLlmError(
        `Sarvam clinical note request failed (${response.status})`,
        errorDetails.code,
        errorDetails.requestId,
        isRetryableHttpStatus(response.status),
      );
    }

    const result = await response.json() as Record<string, unknown>;
    const requestId = typeof result.id === "string" ? result.id : null;
    const usage = readUsage(result, model, Date.now() - began);
    if (usage) options.onUsage?.(usage);

    const choices = result.choices;
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new SarvamLlmError("LLM response has no choices", "empty_response", requestId, true);
    }

    const content = (choices[0] as Record<string, unknown>)?.message as Record<string, unknown> | undefined;
    const contentStr = typeof content?.content === "string" ? content.content : null;

    if (!contentStr) {
      throw new SarvamLlmError("LLM response has no message content", "empty_content", requestId, true);
    }

    return parseSoapContent(contentStr, requestId);
  }

  return {
    async generateSoapDraft(input: GenerateSoapInput): Promise<SoapNoteDraft> {
      let parsed = await requestDraft(input);
      // Now and then the model writes a two- or three-item Objective. One
      // more try nearly always gives the full checklist; keep the fuller one.
      if (!input.regenerate && objectiveItems(parsed.draft.objective) < MIN_OBJECTIVE_ITEMS) {
        try {
          const retry = await requestDraft(input);
          if (objectiveItems(retry.draft.objective) > objectiveItems(parsed.draft.objective)) parsed = retry;
        } catch {
          // the first draft still stands
        }
      }
      // A redraft with an instruction sometimes comes back unchanged (when part
      // of the instruction breaks a rule, the model can drop all of it). Ask
      // once more, and keep the retry if it changed the section.
      const redraft = input.regenerate;
      const unchanged = (text: string) =>
        redraft !== undefined && text.trim() === redraft.currentSections[redraft.section].trim();
      if (redraft?.hint && unchanged(parsed.draft[redraft.section])) {
        try {
          const retry = await requestDraft(input);
          if (!unchanged(retry.draft[redraft.section])) parsed = retry;
        } catch {
          // the first draft still stands
        }
      }

      const { draft } = parsed;
      const transcript = input.correctedTranscript ?? input.transcript;
      const plan = withUrgentReferralFirst(draft.plan);
      // On a redraft, what the clinician has filled in counts as dictated.
      const current = input.regenerate?.currentSections;
      const source = current ? [transcript, ...Object.values(current)].join("\n") : transcript;
      // A redraft keeps what the clinician has done with the findings, so
      // they are put back only on a first draft.
      const examFindings = input.regenerate ? [] : parsed.examFindings;
      const objective = tidyObjective(draft.objective, { plan, transcript, source, examFindings });
      const note = [draft.subjective, objective, draft.assessment, plan].join("\n");
      const subjective = withoutUntranslatedHindi(
        withoutRepeatedFindings(draft.subjective, examFindings),
        note,
        transcript,
      );
      return { ...draft, subjective, objective, plan };
    },
  };
}

export { buildRouteSafeErrorMessage };
