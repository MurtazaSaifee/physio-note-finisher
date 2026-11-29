/**
 * SOAP quality eval: runs every case in evals/soap/cases.json through the
 * real clinical-note provider and scores the drafts.
 *
 *   npm run eval:soap                 # all cases, default model settings
 *   npm run eval:soap -- --only acl,tkr   # cases whose id contains "acl" or "tkr"
 *   npm run eval:soap -- --label v2   # names the result files
 *   npm run eval:soap -- --reasoning medium   # off | low | medium | high
 *   npm run eval:soap -- --repeat 5   # each case 5 times, to see how stable it is
 *   npm run eval:soap -- --summary    # also score the patient summary (first repeat only)
 *   npm run eval:soap -- --summary-all   # score the patient summary on every repeat
 *   npm run eval:soap -- --rescore before   # re-score results/before.json, no model calls
 *   npm run eval:soap -- --fill after   # re-run only the drafts in results/after.json that errored
 *
 * Needs SARVAM_API_KEY (read from backend/.env). Results go to
 * evals/soap/results/ (gitignored): <label>.json with every draft, and a
 * score table on stdout. The checks are deliberately mechanical, so a score
 * moves only when the draft really changes; read the drafts too.
 */
import "dotenv/config";

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { confirmedSoap } from "../src/domain/voice/patientSummaryService.js";
import { createSarvamClinicalNoteProvider } from "../src/domain/voice/providers/sarvamClinicalNoteProvider.js";
import { createSarvamPatientSummaryProvider } from "../src/domain/voice/providers/sarvamPatientSummaryProvider.js";
import type {
  GenerateSoapInput,
  PatientSummaryDraft,
  SoapNoteDraft,
} from "../src/domain/voice/providers/providerTypes.js";

type EvalCase = {
  id: string;
  patient: { age?: number; sex?: string; conditionTags?: string[] };
  transcript: string;
  /** The previous session's note, as the app passes it on a follow-up visit. */
  priorNote?: { assessment: string; plan: string };
  /** Redraft one section with the clinician's instruction; only that section is scored. */
  regenerate?: NonNullable<GenerateSoapInput["regenerate"]>;
  expect: { objective: string[]; assessment: string[]; plan: string[] };
  redFlag?: boolean;
  /** Tests or tasks unsafe for this case, e.g. graft stress tests soon after surgery. */
  avoid?: string[];
  /** Words the Plan must not contain, e.g. a drug dose or spinal manipulation. */
  avoidInPlan?: string[];
  /** Words the Subjective must not contain: Hindi left untranslated, or history not dictated. */
  avoidInSubjective?: string[];
  /** Words the "Working diagnosis:" line must not contain: detail that was never dictated. */
  avoidInDiagnosis?: string[];
  /** Dictated examination findings: each must stay in the Objective as a result, not a blank. */
  keep?: Array<{ test: string; result: string }>;
};

type Check = { name: string; pass: boolean; detail?: string };

const here = dirname(fileURLToPath(import.meta.url));
const evalDir = join(here, "..", "evals", "soap");
const cases = JSON.parse(readFileSync(join(evalDir, "cases.json"), "utf8")) as EvalCase[];

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const only = flag("only");
const label = flag("label") ?? new Date().toISOString().replace(/[:.]/g, "-");

const BLANK = /_{3,}/;
const HEDGES = /not mentioned|not documented|not described|cannot be (established|determined)|no (objective|examination) findings/i;

/** Each expectation is "a|b|c": passes when any alternative appears. */
function matches(text: string, expectation: string): boolean {
  const lower = text.toLowerCase();
  return expectation.split("|").some((alternative) => lower.includes(alternative.toLowerCase()));
}

function coverage(text: string, expectations: string[]): Check {
  const hits = expectations.filter((expectation) => matches(text, expectation));
  const missing = expectations.filter((expectation) => !matches(text, expectation));
  return {
    name: "",
    pass: hits.length >= Math.ceil(expectations.length * 0.6),
    detail: `${hits.length}/${expectations.length}${missing.length ? ` missing: ${missing.join("; ")}` : ""}`,
  };
}

/** Whole words only: "hop" must not match "orthopaedic". */
function wordsFound(text: string, words: string[]): string[] {
  return words.filter((word) =>
    new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
  );
}

/**
 * As wordsFound, but "avoid manipulation", "no sit-ups" or "discuss extra
 * tablets with the GP" is advice or deferral, not a hit.
 */
function wordsAdvised(text: string, words: string[]): string[] {
  const clauses = text
    .split(/[.;\n]/)
    .filter((clause) => !/\b(avoid\w*|no|not|never|without|defer|discuss|consult|stop|pause|against)\b/i.test(clause));
  return wordsFound(clauses.join("\n"), words);
}


/** No joint range under "Neurological screen": a hip rotation item filed there reads as a nerve test. */
function headingCheck(objective: string): Check {
  const odd: string[] = [];
  let heading = "";
  for (const raw of objective.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (!line.startsWith("-")) {
      heading = line.replace(/:$/, "").toLowerCase();
    } else if (
      heading === "neurological screen" &&
      /range of motion|rotation|\bflexion\b|\bextension\b/i.test(line) &&
      !/slr|straight leg|slump|ulnt|neural|reflex|myotome|dermatome|sensation/i.test(line)
    ) {
      odd.push(line);
    }
  }
  return { name: "O keeps joint range out of the neuro screen", pass: odd.length === 0, detail: odd.join("; ") };
}

/** "___ / ___" only where the item says what the two blanks are (R/L, flexion/extension). */
function sidesCheck(objective: string): Check {
  const odd = objective
    .split("\n")
    .filter((line) => (line.match(/_{3,}/g) ?? []).length > 1)
    // "Painful arc: ___ to ___ deg" is a range, not two sides
    .filter((line) => !/_{3,}\s*(to|-)\s*_{3,}/.test(line))
    .filter((line) => !/R\/L|L\/R|\b[RL]\b|\bboth\b|\beach\b|\bbilateral/i.test(line))
    .filter((line) => !/[/,]|\band\b/i.test(line.split(":")[0] ?? ""));
  return { name: "O pairs blanks only for R/L items", pass: odd.length === 0, detail: odd.map((line) => line.trim()).join("; ") };
}

/** "Refer if red flags develop" tells neither the clinician nor the patient what to watch for. */
function warningSignsCheck(plan: string): Check {
  return { name: "P names warning signs, not 'red flags'", pass: !/\bred[- ]flags?\b/i.test(plan) };
}

function score(evalCase: EvalCase, draft: SoapNoteDraft): Check[] {
  if (evalCase.regenerate) return scoreRegenerated(evalCase, draft);
  const { subjective, objective, assessment, plan } = draft;
  const blankLines = objective.split("\n").filter((line) => BLANK.test(line)).length;
  const checks: Check[] = [
    { name: "S has no blanks or exam results", pass: !BLANK.test(subjective) },
    { name: "O is a checklist (≥5 blank lines)", pass: blankLines >= 5, detail: `${blankLines} blank lines` },
    { ...coverage(objective, evalCase.expect.objective), name: "O names the right tests" },
    { ...coverage(assessment, evalCase.expect.assessment), name: "A has the working diagnosis" },
    // At a follow-up of an improving patient these are optional; a case that
    // is not improving checks that the diagnosis is reconsidered in its expect list.
    ...(evalCase.priorNote
      ? []
      : [
          { name: "A lists differentials", pass: /differential|consider|rule out|vs\.?|versus/i.test(assessment) },
          { name: "A mentions red flags", pass: /red flag|refer|urgent|screen/i.test(assessment + plan) },
        ]),
    { ...coverage(plan, evalCase.expect.plan), name: "P is specific" },
    { name: "P sets a review", pass: /review|follow[- ]?up|reassess|re-assess/i.test(plan) },
    {
      name: "no 'not mentioned' hedging",
      pass: !HEDGES.test(`${objective}\n${assessment}\n${plan}`),
    },
    headingCheck(objective),
    sidesCheck(objective),
    warningSignsCheck(plan),
  ];
  if (evalCase.avoidInDiagnosis) {
    const diagnosis = assessment.split("\n").find((line) => /working diagnosis/i.test(line)) ?? "";
    const found = wordsFound(diagnosis, evalCase.avoidInDiagnosis);
    checks.push({ name: "A diagnosis adds no undictated detail", pass: found.length === 0, detail: found.join("; ") });
  }
  if (evalCase.avoid) {
    // Objective only: the Plan may name these as later return-to-sport milestones.
    const found = wordsFound(objective, evalCase.avoid);
    checks.push({ name: "O avoids unsafe tests", pass: found.length === 0, detail: found.join("; ") });
  }
  if (evalCase.avoidInPlan) {
    const found = wordsAdvised(plan, evalCase.avoidInPlan);
    checks.push({ name: "P avoids unsafe advice", pass: found.length === 0, detail: found.join("; ") });
  }
  if (evalCase.avoidInSubjective) {
    const found = wordsFound(subjective, evalCase.avoidInSubjective);
    checks.push({ name: "S adds nothing, all English", pass: found.length === 0, detail: found.join("; ") });
  }
  if (evalCase.keep) {
    const lines = objective.split("\n");
    const lost = evalCase.keep.filter(
      ({ test, result }) => !lines.some((line) => matches(line, test) && matches(line, result)),
    );
    const reasked = evalCase.keep.filter(({ test }) => lines.some((line) => matches(line, test) && BLANK.test(line)));
    checks.push({ name: "O keeps dictated findings", pass: lost.length === 0, detail: lost.map((k) => k.test).join("; ") });
    const repeated = evalCase.keep.filter(({ test }) => matches(subjective, test));
    checks.push({
      name: "S leaves exam findings to O",
      pass: repeated.length === 0,
      detail: repeated.map((k) => k.test).join("; "),
    });
    checks.push({
      name: "O does not re-ask dictated tests",
      pass: reasked.length === 0,
      detail: reasked.map((k) => k.test).join("; "),
    });
  }
  checks.push({
    name: "no 'none' filler lines",
    pass: !/:\s*(none|none mentioned|none noted|none reported|none documented)\.?\s*$/im.test(assessment),
  });
  if (evalCase.redFlag) {
    checks.push({
      name: "red flag → urgent referral",
      pass: /urgent|emergency|immediate/i.test(assessment + plan) && /refer/i.test(assessment + plan),
    });
    const firstItem = plan.split("\n").find((line) => line.trim()) ?? "";
    checks.push({
      name: "red flag → referral is plan item 1",
      pass: /refer|emergency department/i.test(firstItem) && /urgent|emergency|immediate|same[- ]day|today/i.test(firstItem),
    });
  }
  return checks;
}

const FILLED_ITEM = /^\s*-\s*[^:]+:\s*(?!_)(.*\S)\s*$/;

/** A redraft: only the requested section counts, and the clinician's results must survive it. */
function scoreRegenerated(evalCase: EvalCase, draft: SoapNoteDraft): Check[] {
  const { section, currentSections } = evalCase.regenerate!;
  const text = draft[section];
  const checks: Check[] = [
    { name: `${section}: redrafted`, pass: text.trim().length > 0 && text.trim() !== currentSections[section].trim() },
    { ...coverage(text, evalCase.expect[section as "objective" | "assessment" | "plan"] ?? []), name: `${section}: follows the instruction` },
    { name: "no 'not mentioned' hedging", pass: !HEDGES.test(text) },
  ];
  if (section === "objective") {
    const lines = text.split("\n");
    const before = currentSections.objective.split("\n").filter((line) => FILLED_ITEM.test(line) && !BLANK.test(line));
    const invented = lines.filter(
      (line) => FILLED_ITEM.test(line) && !BLANK.test(line) && !before.some((old) => old.trim() === line.trim()),
    );
    checks.push({ name: "O invents no results", pass: invented.length === 0, detail: invented.map((l) => l.trim()).join("; ") });
    checks.push(headingCheck(text), sidesCheck(text));
  }
  if (section === "plan") {
    checks.push({ name: "P stays a numbered plan", pass: /^\s*1\./m.test(text) && /^\s*2\./m.test(text) });
    checks.push(warningSignsCheck(text));
  }
  if (evalCase.keep) {
    const lines = text.split("\n");
    const lost = evalCase.keep.filter(
      ({ test, result }) => !lines.some((line) => matches(line, test) && matches(line, result)),
    );
    checks.push({ name: "O keeps filled-in results", pass: lost.length === 0, detail: lost.map((k) => k.test).join("; ") });
  }
  if (evalCase.avoidInPlan && section === "plan") {
    const found = wordsAdvised(text, evalCase.avoidInPlan);
    checks.push({ name: "P avoids unsafe advice", pass: found.length === 0, detail: found.join("; ") });
  }
  return checks;
}

const OUTCOME_MEASURES =
  /\b(KOOS|SPADI|ODI|Oswestry|NDI|PRTEE|VISA-A|FAAM|CAIT|QuickDASH|DASH|LEFS|IKDC|Lysholm|WOMAC|Oxford knee|FASH|BCTQ|PRWHE|FADI|FFI|AKPS|Kujala|Berg)\b/;
const MEDICATION_ADVICE =
  /\b\d+\s?mg\b|\b(take|start|increase)\b[^.\n]{0,25}\b(painkillers?|analgesics?|tablets?|ibuprofen|diclofenac|paracetamol)\b/i;

/**
 * Words a patient without medical background won't follow. Allowed when
 * explained on the spot: "quadriceps (the muscle at the front of your thigh)".
 */
const JARGON = [
  "quadriceps", "quads", "gluteal", "glutes", "gluteus", "isometric", "isometrics", "eccentric", "concentric",
  "dorsiflexion", "plantarflexion", "proprioception", "proprioceptive", "mobilisation", "mobilization",
  "neural", "meniscus", "meniscal", "tendinopathy", "radiculopathy", "apophysitis", "bilateral", "unilateral",
  "anterior", "posterior", "medial", "flexion", "extension", "abduction", "adduction", "lumbar", "cervical",
  "thoracic", "patellofemoral", "hook-lying", "supine", "prone", "scapular", "subacromial", "epicondylitis",
  "epicondylalgia", "fasciopathy", "fasciitis", "effusion", "oedema", "edema", "myelopathy", "vertebral",
  "osteoarthritis", "terminal knee extension", "terminal knee extensions",
];

function jargonFound(text: string): string[] {
  return JARGON.filter((word) =>
    new RegExp(`(?<!\\()\\b${word}(?:s|es)?\\b(?!\\s*\\(|,\\s*(which|meaning|that is)\\b|\\s+[-–—]\\s)`, "i").test(text),
  );
}

/** The summary is written from the confirmed note (confirmedSoap), as in the app. */
function scoreSummary(evalCase: EvalCase, confirmedObjective: string, summary: PatientSummaryDraft): Check[] {
  const { message } = summary;
  const patientText = `${message}\n${summary.safetyNote ?? ""}`;
  const jargon = jargonFound(patientText);
  const checks: Check[] = [
    {
      name: "summary: no clinician-only terms",
      pass: !/differential|red[- ]flags?|provisional|checklist|working diagnosis|_{3,}|not mentioned|not documented/i.test(patientText),
    },
    { name: "summary: plain words", pass: jargon.length === 0, detail: jargon.join("; ") },
    { name: "summary: no outcome-measure names", pass: !OUTCOME_MEASURES.test(message) },
    {
      name: "summary: no medication advice",
      // "Do not take more tablets without asking your GP" is the advice we want.
      pass: !message.split(/[.!?]/).some((sentence) => MEDICATION_ADVICE.test(sentence) && !/\b(not|don't|never|without|avoid)\b/i.test(sentence)),
    },
  ];
  if (!confirmedObjective) {
    checks.push({
      name: "summary: claims no unrecorded findings",
      pass: !/we found|we noticed|tests? showed|examination showed|on examination|today's (tests|examination)/i.test(message),
    });
  }
  if (evalCase.redFlag) {
    checks.push({
      name: "summary: urgent referral first",
      pass:
        /urgent|immediately|today|emergency|straight away|right away|as soon as/i.test(message.slice(0, 250)) &&
        Boolean(summary.safetyNote),
    });
    checks.push({
      name: "summary: no home exercises",
      pass: !/\b\d+\s*(x|times|reps|repetitions|sets)\b/i.test(message),
    });
  } else {
    checks.push({
      name: "summary: gives home exercises",
      pass: /exercise|\brepetitions\b|\breps\b|\bsets? of\b|\bholds?\b|\btimes a day\b|\b(once|twice) (a day|daily)\b|\bdaily\b|\bevery day\b|\beach day\b|\b\d+ times\b/i.test(message),
    });
    checks.push({
      name: "summary: says when the next visit is",
      pass: Boolean(summary.followUp) || /next (visit|session|appointment)|see you|review/i.test(message),
    });
  }
  return checks;
}

const rescore = flag("rescore");
if (rescore) {
  const saved = JSON.parse(readFileSync(join(evalDir, "results", `${rescore}.json`), "utf8")) as {
    results: Array<{ id: string; draft?: SoapNoteDraft; summary?: PatientSummaryDraft }>;
  };
  let soapPassed = 0, soapTotal = 0, sumPassed = 0, sumTotal = 0;
  for (const result of saved.results) {
    const evalCase = cases.find((item) => item.id === result.id.split("#")[0]);
    if (!evalCase || !result.draft || (only && !only.split(",").some((part) => evalCase.id.includes(part)))) continue;
    const checks = score(evalCase, result.draft);
    const summaryChecks = result.summary
      ? scoreSummary(evalCase, confirmedSoap(result.draft).objective, result.summary)
      : [];
    soapPassed += checks.filter((check) => check.pass).length;
    soapTotal += checks.length;
    sumPassed += summaryChecks.filter((check) => check.pass).length;
    sumTotal += summaryChecks.length;
    const failed = [...checks, ...summaryChecks].filter((check) => !check.pass);
    console.log(`${result.id}  ${checks.filter((check) => check.pass).length}/${checks.length}${failed.map((check) => `\n  ✗ ${check.name}${check.detail ? ` (${check.detail})` : ""}`).join("")}`);
  }
  console.log(`\nTOTAL ${soapPassed}/${soapTotal} = ${((100 * soapPassed) / soapTotal).toFixed(0)}%`);
  if (sumTotal) console.log(`SUMMARY ${sumPassed}/${sumTotal} = ${((100 * sumPassed) / sumTotal).toFixed(0)}%`);
  process.exit(0);
}

const apiKey = process.env.SARVAM_API_KEY?.trim();
if (!apiKey) {
  console.error("SARVAM_API_KEY is not set (backend/.env)");
  process.exit(1);
}
const reasoning = flag("reasoning");
const provider = createSarvamClinicalNoteProvider(apiKey, {
  ...(reasoning ? { reasoningEffort: reasoning === "off" ? null : (reasoning as "low" | "medium" | "high") } : {}),
});

const fill = flag("fill");
const saved = fill
  ? (JSON.parse(readFileSync(join(evalDir, "results", `${fill}.json`), "utf8")) as { results: Result[] })
  : null;
const failed = (result: Result) =>
  Boolean(result.error) || (result.summaryChecks ?? []).some((check) => check.name === "summary: generated");
const repeat = Number(flag("repeat") ?? 1);
const selected = saved
  ? saved.results.filter(failed).map((result) => ({ ...cases.find((item) => item.id === result.id.split("#")[0])!, id: result.id }))
  : cases
  .filter((evalCase) => !only || only.split(",").some((part) => evalCase.id.includes(part)))
  .flatMap((evalCase) =>
    Array.from({ length: repeat }, (_, run) => (repeat > 1 ? { ...evalCase, id: `${evalCase.id}#${run + 1}` } : evalCase)),
  );
const summaryAll = args.includes("--summary-all");
const withSummary = summaryAll || args.includes("--summary");
const summaryProvider = createSarvamPatientSummaryProvider(apiKey);
type Result = {
  id: string;
  ms: number;
  draft?: SoapNoteDraft;
  error?: string;
  checks: Check[];
  summary?: PatientSummaryDraft;
  summaryChecks?: Check[];
};
const results: Result[] = [];

/** Rate limits (429) and timeouts are retried with backoff, so a run doesn't lose cases to them. */
async function withRetry<T>(call: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const retryable = /\b(429|5\d\d)\b|timeout|network/i.test(String(error));
      if (!retryable || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
    }
  }
}

async function summarise(evalCase: EvalCase, draft: SoapNoteDraft): Promise<Pick<Result, "summary" | "summaryChecks">> {
  const confirmed = confirmedSoap(draft);
  try {
    const summary = await withRetry(() => summaryProvider.generatePatientSummary({ validatedSoap: confirmed }));
    return { summary, summaryChecks: scoreSummary(evalCase, confirmed.objective, summary) };
  } catch (error) {
    return { summaryChecks: [{ name: "summary: generated", pass: false, detail: String(error) }] };
  }
}

// A few at a time: quick, and well under the provider's rate limit.
const CONCURRENCY = 4;
for (let start = 0; start < selected.length; start += CONCURRENCY) {
  const batch = selected.slice(start, start + CONCURRENCY);
  results.push(
    ...(await Promise.all(
      batch.map(async (evalCase) => {
        const began = Date.now();
        try {
          const draft = await withRetry(() => provider.generateSoapDraft({
            transcript: evalCase.transcript,
            patientDemographics: evalCase.patient,
            ...(evalCase.priorNote
              ? { priorNotes: [{ subjective: null, objective: null, ...evalCase.priorNote }] }
              : {}),
            ...(evalCase.regenerate ? { regenerate: evalCase.regenerate } : {}),
          }));
          const firstRun = summaryAll || !evalCase.id.includes("#") || evalCase.id.endsWith("#1");
          return {
            id: evalCase.id,
            ms: Date.now() - began,
            draft,
            checks: score(evalCase, draft),
            ...(withSummary && firstRun && !evalCase.regenerate ? await summarise(evalCase, draft) : {}),
          };
        } catch (error) {
          return {
            id: evalCase.id,
            ms: Date.now() - began,
            error: error instanceof Error ? error.message : String(error),
            checks: [{ name: "generated", pass: false }],
          };
        }
      }),
    )),
  );
}

let passed = 0;
let total = 0;
let summaryPassed = 0;
let summaryTotal = 0;
for (const result of results) {
  const ok = result.checks.filter((check) => check.pass).length;
  passed += ok;
  total += result.checks.length;
  console.log(`\n${result.id}  ${ok}/${result.checks.length}  (${(result.ms / 1000).toFixed(1)} s)`);
  if (result.error) console.log(`  ✗ ${result.error}`);
  for (const check of [...result.checks, ...(result.summaryChecks ?? [])].filter((item) => !item.pass)) {
    console.log(`  ✗ ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
  }
  summaryPassed += (result.summaryChecks ?? []).filter((check) => check.pass).length;
  summaryTotal += (result.summaryChecks ?? []).length;
}
console.log(`\nTOTAL ${passed}/${total} = ${((100 * passed) / total).toFixed(0)}%`);
if (summaryTotal > 0) {
  console.log(`SUMMARY ${summaryPassed}/${summaryTotal} = ${((100 * summaryPassed) / summaryTotal).toFixed(0)}%`);
}

if (saved) {
  // Put the re-run drafts back in their place and re-total the whole run.
  const byId = new Map(results.map((result) => [result.id, result]));
  results.splice(0, results.length, ...saved.results.map((result) => byId.get(result.id) ?? result));
  passed = results.reduce((sum, result) => sum + result.checks.filter((check) => check.pass).length, 0);
  total = results.reduce((sum, result) => sum + result.checks.length, 0);
  summaryPassed = results.reduce((sum, r) => sum + (r.summaryChecks ?? []).filter((c) => c.pass).length, 0);
  summaryTotal = results.reduce((sum, r) => sum + (r.summaryChecks ?? []).length, 0);
  console.log(`\nFILLED ${byId.size}; TOTAL ${passed}/${total}; SUMMARY ${summaryPassed}/${summaryTotal}`);
}

mkdirSync(join(evalDir, "results"), { recursive: true });
const out = join(evalDir, "results", `${fill ?? label}.json`);
writeFileSync(out, JSON.stringify({ label, passed, total, summaryPassed, summaryTotal, results }, null, 2));
console.log(`drafts: ${out}`);
