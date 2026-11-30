export class ProviderError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly requestId: string | null,
    public readonly isRetryable: boolean,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export class SarvamSttError extends ProviderError {
  constructor(message: string, code: string, requestId: string | null, isRetryable: boolean) {
    super(message, code, requestId, isRetryable);
    this.name = "SarvamSttError";
  }
}

export class SarvamLlmError extends ProviderError {
  constructor(message: string, code: string, requestId: string | null, isRetryable: boolean) {
    super(message, code, requestId, isRetryable);
    this.name = "SarvamLlmError";
  }
}

/**
 * Classify an HTTP status code as retryable.
 * Retryable: 429, 500, 503, and network-level timeouts (no status).
 * Non-retryable: 400, 401, 403, 404, 422, etc.
 */
export function isRetryableHttpStatus(status: number | undefined): boolean {
  if (status === undefined) return true; // network error / timeout
  return status === 429 || status === 500 || status === 503;
}

/**
 * Build a route-safe error message that never includes raw provider payloads.
 */
export function buildRouteSafeErrorMessage(error: ProviderError): string {
  return `[${error.name}] ${error.message}${error.requestId ? ` (request: ${error.requestId})` : ""}`;
}

export const AI_PROVIDER_UNAVAILABLE_MESSAGE = "AI service is unavailable. Please try again later.";

/**
 * The HTTP answer for a failed AI provider call. A clinician cannot fix a
 * rejected API key or an outage, so they get one plain message; operators
 * see the provider's error code in the logs. 503 says "try again" (rate
 * limit, outage, timeout); 502 says the provider refused us outright.
 */
export function providerErrorResponse(error: ProviderError): {
  statusCode: 502 | 503;
  body: { error: string; code: "ai_provider_unavailable" };
} {
  return {
    statusCode: error.isRetryable ? 503 : 502,
    body: { error: AI_PROVIDER_UNAVAILABLE_MESSAGE, code: "ai_provider_unavailable" },
  };
}
