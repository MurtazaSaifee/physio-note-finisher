import type { GenerateSummaryInput } from "../providers/providerTypes.js";

/**
 * Clinical words that leak from the plan into the patient's message. The
 * prompt asks for them to be rewritten; if one survives, the provider asks
 * for a repair (summaryProblems).
 */
export const CLINICAL_WORDS = [
  "quadriceps", "quads", "hamstrings", "gluteal", "glutes", "isometric", "isometrics", "eccentric", "flexion",
  "extension", "abduction", "adduction", "dorsiflexion", "plantarflexion", "scapular", "lumbar", "cervical",
  "thoracic", "meniscus", "meniscal", "patellofemoral", "tendinopathy", "bilateral", "mobilisation",
  "mobilization", "range of motion", "protocol", "open-chain", "closed-chain", "proprioception", "prone", "supine",
  "fasciopathy", "fasciitis", "effusion", "oedema", "myelopathy", "radiculopathy", "neurological", "vascular",
  "red flags", "red flag", "gluteus", "concentric", "proprioceptive", "neural", "apophysitis", "unilateral",
  "anterior", "posterior", "medial", "subacromial", "epicondylitis", "epicondylalgia", "vertebral",
  "osteoarthritis", "edema", "hook-lying",
];

/**
 * Clinical words in the text that are not explained: "extension (straightening)",
 * "straightening (extension)" and "extension, which means straightening" are fine.
 */
export function unexplainedClinicalWords(text: string): string[] {
  return CLINICAL_WORDS.filter((word) =>
    new RegExp(`(?<!\\()\\b${word}(?:s|es)?\\b(?!\\s*\\(|,\\s*(which|meaning|that is)\\b|\\s+[-–—]\\s)`, "i").test(text),
  );
}

const DOSE = /\b\d+\s*(x|×|sets?|reps?|repetitions|times|seconds|secs?|s\b|minutes|min)\b|\b(once|twice|daily|every day)\b/i;
const URGENT_FIRST_LINE = /urgent|emergency|immediate|same[- ]day|today/i;

/**
 * What a patient summary must not lack, checked against the note it came
 * from: clinical words left unexplained, the home exercises when the plan has
 * them, and the next visit when the plan sets one.
 */
export function summaryProblems(
  draft: { message: string; safetyNote?: string | null; followUp?: string | null },
  plan: string,
): string[] {
  const problems: string[] = [];
  const words = unexplainedClinicalWords(`${draft.message}\n${draft.safetyNote ?? ""}`);
  if (words.length > 0) {
    problems.push(`A patient without medical background would not understand: ${words.join(", ")}. Put each in plain words, or explain it in brackets straight after it.`);
  }
  const urgent = URGENT_FIRST_LINE.test(plan.trim().split("\n")[0] ?? "");
  if (!urgent && DOSE.test(plan) && !DOSE.test(draft.message)) {
    problems.push("The message leaves out the home exercises. Add every exercise in the plan, each with how many and how often.");
  }
  if (/\breview\b|follow[- ]?up/i.test(plan) && !draft.followUp && !/next (visit|session|appointment)|come back|see you/i.test(draft.message)) {
    problems.push("The message leaves out when the next visit is.");
  }
  return problems;
}

export function buildSummaryRepairRequest(problems: string[]): string {
  return [...problems, "Keep everything else the same. Return the same JSON only."].join("\n");
}

export function buildSummarySystemPrompt(): string {
  return `You are a physiotherapist in India writing a short message to your patient after today's session, from the clinical note you have confirmed.
The patient has no medical background. Write as you would speak to them: warm, direct, plain words, short sentences.
Do not wrap the JSON in markdown fences.
Return JSON only.
Return only valid JSON matching this schema:

{
  "message": "string (required, patient-friendly summary)",
  "language": "string (optional, BCP-47 language code)",
  "safetyNote": "string or null",
  "followUp": "string or null"
}

The message covers, in this order and only where the note supports it:
1. What is going on, in one or two plain sentences: the working diagnosis explained simply (for example "irritation of the tendon on the outside of the elbow"), not the medical term alone.
2. What we found today: only results written in the Objective. What the patient told us is not a finding. If the note has no Objective, skip this point without comment: never write "we found", "we noted" or "we checked", and never say that nothing was recorded.
3. What to do at home: every exercise in the plan, each with how many, how often, and how much pain is acceptable; then activity and load advice. Never skip this point when the plan has exercises.
4. What to avoid for now: only things the patient does themselves. Leave out what the clinician will or will not do (manipulation, testing, manual therapy).
5. When the next visit is.
Usually 6 to 12 short sentences. Points 3 and 5 are never left out when the plan has exercises and a review.

Rules:
- Use only what the note says. Do not add new diagnoses, treatments, exercises or medication.
- Plain words: describe an exercise by what the patient does ("lie on your front and push up on your hands"), not by its technical name alone. Never copy clinical wording such as "loaded spinal flexion", "isometric quadriceps sets" or "apophysitis"; say it the way you would to the patient. For example:
  - "quadriceps sets" → "tighten the muscle at the front of your thigh, pressing the back of your knee into the bed"
  - "isometric" → "push against it without moving"
  - "gluteal bridges" → "lie on your back with knees bent and lift your hips"
  - "terminal knee extension" → "straighten your knee fully against the band"
  - "meniscus" → "the cushion of cartilage inside the knee"
  - "lumbar" → "lower back"; "cervical" → "neck"; "bilateral" → "both"
  - "medial" → "inner side"; "anterior" → "front"; "posterior" → "back"; "vertebral" → "of the spine"
  - "flexion" → "bending"; "extension" → "straightening"; "abduction" → "lifting out to the side"
  - "osteoarthritis" → "wear and tear of the joint"
  If a medical word helps the patient, explain it in brackets straight after it.
- Before answering, reread the message and safety note as the patient would. The plan is written for clinicians, so its words leak in: rewrite every one of these, or explain it in brackets straight after it: ${CLINICAL_WORDS.join(", ")}.
- Never mention differential diagnoses, "red flags to screen", "provisional", examination checklists or outcome-measure names; those are for the clinician.
- If the note says urgent medical review or referral is needed, the message opens with it: the first sentence says where to go and how soon (for example "Please go to the emergency department today ..."). Then only the plan's advice for while they wait. Put the referral in safetyNote too. Do not give home exercises in that case.
- Otherwise put in safetyNote the one or two warning signs from the plan that should make them contact the clinic sooner, in plain words, or null if the plan names none. Name the signs themselves; never write "red flags" or "warning signs" without saying what they are, and never copy the clinician's list of red flags to screen.
- Never advise on medication beyond what the plan says (for example "discuss pain relief with your doctor").
- followUp: the next visit timing from the plan, or null.
- Never write "not mentioned" or describe what is missing from the note.
- If a patient language preference is provided, write the message in that language when possible and set the matching language code.`;
}

export function buildSummaryUserPrompt(input: GenerateSummaryInput): string {
  const soap = input.validatedSoap;

  const lines = [
    `Confirmed clinical note:`,
    `Subjective: ${soap.subjective}`,
    // No Objective line when nothing was filled in: given one, the model
    // writes "today we found ..." from the history.
    ...(soap.objective.trim() ? [`Objective: ${soap.objective}`] : []),
    `Assessment: ${soap.assessment}`,
    `Plan: ${soap.plan}`,
  ];

  if (input.transcriptLanguage) {
    lines.push(`Original transcript language: ${input.transcriptLanguage}`);
  }
  if (input.patientLanguagePreference) {
    lines.push(`Patient language preference: ${input.patientLanguagePreference}`);
  }
  if (input.clinicTonePreference) {
    lines.push(`Tone preference: ${input.clinicTonePreference}`);
  }

  lines.push("Return JSON only with keys message, optional language, safetyNote, and followUp.");
  lines.push("Do not include markdown fences, prose, or extra keys.");
  return lines.join("\n");
}
