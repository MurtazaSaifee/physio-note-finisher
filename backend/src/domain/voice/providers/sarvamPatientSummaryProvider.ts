import { z } from "zod";

import type { PatientSummaryProvider, GenerateSummaryInput, PatientSummaryDraft } from "./providerTypes.js";
import { SarvamLlmError, isRetryableHttpStatus } from "./providerErrors.js";
import { buildSarvamHeaders, parseSarvamApiErrorDetails, readUsage, SARVAM_V1_CHAT_URL, withoutThinking, type LlmUsage } from "./sarvamApi.js";
import {
  buildSummaryRepairRequest,
  buildSummarySystemPrompt,
  buildSummaryUserPrompt,
  summaryProblems,
  unexplainedClinicalWords,
} from "../prompts/patientSummaryPrompt.js";

type SummaryText = { message: string; safetyNote?: string | null; followUp?: string | null };

// Each unexplained word counts, so a repair that explains two of three is kept.
function problemCount(draft: SummaryText, plan: string): number {
  return summaryProblems(draft, plan).length + unexplainedClinicalWords(`${draft.message}\n${draft.safetyNote ?? ""}`).length;
}


const SARVAM_MODEL = "sarvam-105b";
const SARVAM_TEMPERATURE = 0.2;

const patientSummaryDraftSchema = z.object({
  message: z.string().max(4000),
  language: z.string().max(80).optional(),
  safetyNote: z.string().max(1000).nullable().optional(),
  followUp: z.string().max(1000).nullable().optional(),
}).strict();

const patientSummaryResponseFormat = {
  type: "json_schema",
  json_schema: {
    name: "patient_summary_draft",
    description: "Patient-friendly physiotherapy visit summary in structured JSON",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["message"],
      properties: {
        message: { type: "string" },
        language: { type: "string" },
        safetyNote: { type: ["string", "null"] },
        followUp: { type: ["string", "null"] },
      },
    },
  },
} as const;

type SarvamPatientSummaryProviderOptions = {
  model?: string;
  temperature?: number;
  /** Called after every model call (retries included), with its tokens and time. */
  onUsage?: (usage: LlmUsage) => void;
  /** Defaults to Sarvam /v1, which serves only sarvam-105b; other models need SARVAM_V2_CHAT_URL. */
  chatUrl?: string;
  /** Off by default: null on /v1, "none" on /v2. Models that always reason take "low". */
  reasoningEffort?: "none" | "low" | "medium" | "high" | null;
};

function parseSummaryContent(raw: unknown, requestId: string | null): PatientSummaryDraft {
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

  const validated = patientSummaryDraftSchema.safeParse(parsed);
  if (!validated.success) {
    throw new SarvamLlmError(
      `LLM JSON failed schema validation: ${validated.error.message}`,
      "invalid_json_shape",
      requestId,
      true,
    );
  }

  const { message, language, safetyNote, followUp } = validated.data;

  return {
    message,
    ...(language ? { language } : {}),
    ...(safetyNote !== undefined ? { safetyNote } : {}),
    ...(followUp !== undefined ? { followUp } : {}),
  };
}

/**
 * With no examination results in the note, a sentence like "Today we checked
 * your back and found stiffness" is invented, and the model writes one
 * however the prompt asks it not to. Drop any sentence that reports an
 * examination when the confirmed Objective is empty.
 */
const EXAMINATION_SENTENCE =
  /\b(we|i)\b[^.!?]{0,30}\b(found|saw|noted|noticed|checked|observed|examined|measured|tested|recorded)\b|\btoday's (tests?|examination)\b/i;

export function withoutUnrecordedFindings(message: string, objective: string): string {
  if (objective.trim()) return message;
  const sentences = message.match(/[^.!?]+[.!?]+(\s+|$)|[^.!?]+$/g) ?? [message];
  return sentences
    .filter((sentence) => !EXAMINATION_SENTENCE.test(sentence))
    .join("")
    .trim();
}

export function createSarvamPatientSummaryProvider(
  apiKey: string,
  options: SarvamPatientSummaryProviderOptions = {},
): PatientSummaryProvider {
  const model = options.model ?? SARVAM_MODEL;
  const chatUrl = options.chatUrl ?? SARVAM_V1_CHAT_URL;
  const reasoningEffort = options.reasoningEffort === undefined ? null : options.reasoningEffort;
  const temperature = options.temperature ?? SARVAM_TEMPERATURE;

  type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

  async function requestSummary(messages: ChatMessage[]): Promise<{ draft: PatientSummaryDraft; content: string }> {
    const body = JSON.stringify({
      model,
      messages,
      reasoning_effort: reasoningEffort,
      response_format: patientSummaryResponseFormat,
      temperature,
      top_p: 1.0,
      max_tokens: 1024,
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
    } catch {
      throw new SarvamLlmError("Sarvam patient summary request failed", "network_error", null, true);
    }

    if (!response.ok) {
      const errorDetails = await parseSarvamApiErrorDetails(response);
      throw new SarvamLlmError(
        `Sarvam patient summary request failed (${response.status})`,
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

    const message = (choices[0] as Record<string, unknown>)?.message as Record<string, unknown> | undefined;
    const content = typeof message?.content === "string" ? message.content : null;

    if (!content) {
      throw new SarvamLlmError("LLM response has no message content", "empty_content", requestId, true);
    }

    return { draft: parseSummaryContent(content, requestId), content };
  }

  return {
    async generatePatientSummary(input: GenerateSummaryInput): Promise<PatientSummaryDraft> {
      const messages: ChatMessage[] = [
        { role: "system", content: buildSummarySystemPrompt() },
        { role: "user", content: buildSummaryUserPrompt(input) },
      ];
      const first = await requestSummary(messages);
      let draft = first.draft;

      // Now and then the model stops after a sentence or two, or copies the
      // plan's clinical words ("isometric holds"). Ask once for a repair, and
      // keep it only if it has fewer problems than the first draft.
      const plan = input.validatedSoap.plan;
      const problems = summaryProblems(draft, plan);
      if (problems.length > 0) {
        try {
          const repaired = await requestSummary([
            ...messages,
            { role: "assistant", content: first.content },
            { role: "user", content: buildSummaryRepairRequest(problems) },
          ]);
          if (problemCount(repaired.draft, plan) < problemCount(draft, plan)) draft = repaired.draft;
        } catch {
          // the first draft is still a valid summary
        }
      }
      return { ...draft, message: withoutUnrecordedFindings(draft.message, input.validatedSoap.objective) };
    },
  };
}
