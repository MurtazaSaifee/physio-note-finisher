type SarvamApiErrorDetails = {
  code: string;
  requestId: string | null;
};

const SAFE_PROVIDER_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const PRIVATE_IPV4 =
  /^(?:10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function assertSafeProviderFileUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Unsafe provider file URL");
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const privateIpv6 =
    hostname === "::1" ||
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    hostname.startsWith("fe80:");

  if (
    url.protocol !== "https:" ||
    Boolean(url.username || url.password) ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    PRIVATE_IPV4.test(hostname) ||
    privateIpv6
  ) {
    throw new Error("Unsafe provider file URL");
  }

  return url;
}

export function buildSarvamHeaders(
  apiKey: string,
  extraHeaders: Record<string, string> = {},
): Record<string, string> {
  return {
    "api-subscription-key": apiKey,
    ...extraHeaders,
  };
}

export function extractSarvamApiErrorDetails(
  payload: unknown,
  fallbackCode: string,
): SarvamApiErrorDetails {
  const root = isRecord(payload) ? payload : {};
  const nestedError = isRecord(root.error) ? root.error : null;

  const messageSource = nestedError ?? root;

  const requestId = typeof messageSource.request_id === "string"
    ? messageSource.request_id
    : typeof root.request_id === "string"
      ? root.request_id
      : null;

  return {
    // Provider response bodies are untrusted. Keep only app-owned HTTP status
    // classification and a format-checked opaque request identifier.
    code: fallbackCode,
    requestId: requestId && SAFE_PROVIDER_REQUEST_ID.test(requestId) ? requestId : null,
  };
}

export async function parseSarvamApiErrorDetails(response: Response): Promise<SarvamApiErrorDetails> {
  let payload: unknown = null;

  try {
    payload = await response.json();
  } catch {
    // Ignore non-JSON error bodies and fall back to the HTTP status text.
  }

  return extractSarvamApiErrorDetails(
    payload,
    `http_${response.status}`,
  );
}

/** Tokens and time for one chat completion call, for cost and latency reporting. */
export type LlmUsage = {
  model: string;
  promptTokens: number;
  completionTokens: number;
  /** Prompt tokens served from the provider's cache, billed at a lower rate. */
  cachedTokens: number;
  ms: number;
};

/** Reads the OpenAI-style `usage` block; it is optional in Sarvam's API. */
export function readUsage(result: Record<string, unknown>, model: string, ms: number): LlmUsage | null {
  const usage = isRecord(result.usage) ? result.usage : null;
  if (!usage || typeof usage.prompt_tokens !== "number" || typeof usage.completion_tokens !== "number") return null;
  const details = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : null;
  return {
    model,
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    cachedTokens: typeof details?.cached_tokens === "number" ? details.cached_tokens : 0,
    ms,
  };
}

export const SARVAM_V1_CHAT_URL = "https://api.sarvam.ai/v1/chat/completions";
/** Sarvam's OpenAI-compatible API, which also serves open-weight models (GLM, DeepSeek, Gemma). */
export const SARVAM_V2_CHAT_URL = "https://api.sarvam.ai/v2/chat/completions";

/** Some /v2 reasoning models put their thinking, closed by </think>, before the answer. */
export function withoutThinking(content: string): string {
  const end = content.lastIndexOf("</think>");
  return (end >= 0 ? content.slice(end + "</think>".length) : content).trim();
}
