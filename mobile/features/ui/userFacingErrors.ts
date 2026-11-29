export const GENERIC_UNEXPECTED_ERROR_TITLE = "Something went wrong";
export const GENERIC_UNEXPECTED_ERROR_MESSAGE =
  "Something went wrong. Please try again.";

export const NETWORK_ERROR_MESSAGE =
  "Could not reach the server. Check your internet connection and try again.";
export const RATE_LIMITED_MESSAGE = "Too many attempts. Wait a minute, then try again.";
export const SERVER_ERROR_MESSAGE =
  "The server is having trouble right now. Please try again in a minute.";

// What fetch throws when the request never got a response: React Native
// ("Network request failed") and browsers ("Failed to fetch", "Load failed").
// Aborted and timed-out requests are recognised by error name, not by text,
// so a server message such as "SES timeout" is not mistaken for one.
const NETWORK_FAILURE = /^(network request failed|failed to fetch|load failed|network error)$/i;
const NETWORK_ERROR_NAMES = new Set(["AbortError", "TimeoutError"]);

const SAFE_ERROR_MESSAGES = new Set([
  "Email already registered",
  "Sign-up is by invitation only",
  "Invalid credentials",
  "Invalid verification code",
  "AI service is unavailable. Please try again later.",
]);

function extractErrorMessage(error: unknown): string | null {
  if (error instanceof Error) {
    const message = error.message.trim();
    return message.length > 0 ? message : null;
  }

  if (typeof error === "string") {
    const message = error.trim();
    return message.length > 0 ? message : null;
  }

  if (error && typeof error === "object") {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === "string" && maybeMessage.trim().length > 0) {
      return maybeMessage.trim();
    }
  }

  return null;
}

/** Server 429s that explain themselves (a daily AI limit, a paused sign-in). */
const EXPLAINED_RATE_LIMITS = new Set(["daily_limit_reached", "too_many_sign_in_attempts"]);

function explainedRateLimitMessage(error: unknown): string | null {
  const details = (error as { details?: unknown } | null)?.details;
  if (!details || typeof details !== "object") {
    return null;
  }
  const { error: code, message } = details as { error?: unknown; message?: unknown };
  return typeof code === "string" &&
    EXPLAINED_RATE_LIMITS.has(code) &&
    typeof message === "string" &&
    message.trim().length > 0
    ? message.trim()
    : null;
}

function extractStatus(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : null;
}

/**
 * A message safe to show: the server's own text when it is on the allowlist,
 * otherwise what kind of failure it was (no connection, rate limited, server
 * fault), and only then the caller's fallback, which can assume the server
 * answered and rejected the input.
 */
export function getUserSafeErrorMessage(
  error: unknown,
  fallback = GENERIC_UNEXPECTED_ERROR_MESSAGE,
): string {
  const message = extractErrorMessage(error);
  if (message && SAFE_ERROR_MESSAGES.has(message)) {
    return message;
  }

  const status = extractStatus(error);
  const name = (error as { name?: unknown } | null)?.name;
  const isNetworkFailure =
    (typeof name === "string" && NETWORK_ERROR_NAMES.has(name)) ||
    (message !== null && NETWORK_FAILURE.test(message));
  if (status === null && isNetworkFailure) {
    return NETWORK_ERROR_MESSAGE;
  }
  if (status === 429) {
    return explainedRateLimitMessage(error) ?? RATE_LIMITED_MESSAGE;
  }
  if (status !== null && status >= 500) {
    return SERVER_ERROR_MESSAGE;
  }

  return fallback;
}

export function getUserSafeAlertCopy(
  error: unknown,
  fallbackMessage = "Please try again.",
): { title: string; message: string } {
  return {
    title: GENERIC_UNEXPECTED_ERROR_TITLE,
    message: getUserSafeErrorMessage(error, fallbackMessage),
  };
}

export const WRONG_OR_EXPIRED_CODE_MESSAGE =
  "That code is wrong or has expired. Check it, or send a new code.";

/** For a failed code check: the server says "Invalid verification code" for a typo and an expired code alike. */
export function getCodeErrorMessage(error: unknown): string {
  const message = getUserSafeErrorMessage(error, WRONG_OR_EXPIRED_CODE_MESSAGE);
  return message === "Invalid verification code" ? WRONG_OR_EXPIRED_CODE_MESSAGE : message;
}
