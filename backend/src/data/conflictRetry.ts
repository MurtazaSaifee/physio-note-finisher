/**
 * Aurora DSQL uses optimistic concurrency: it does not make a second writer
 * wait for a row lock, it lets both run and then rejects one of them at
 * COMMIT ("change conflicts with another transaction", code OC000, SQLSTATE
 * 40001). A schema change racing a transaction gives OC001. The fix in both
 * cases is to run the whole transaction again. PostgreSQL gives the same
 * SQLSTATE for serialization failures, so this is safe to use everywhere.
 */

const RETRYABLE_SQLSTATES = new Set(["40001"]);
const RETRYABLE_PRISMA_CODES = new Set(["P2034"]);
const RETRYABLE_TEXT = /\b(OC000|OC001|40001|TransactionWriteConflict)\b/;

function readString(value: unknown, key: string): string | undefined {
  if (value && typeof value === "object" && key in value) {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === "string" ? field : undefined;
  }
  return undefined;
}

export function isRetryableConflict(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 4) {
    return false;
  }
  const code = readString(error, "code");
  if (code && (RETRYABLE_SQLSTATES.has(code) || RETRYABLE_PRISMA_CODES.has(code))) {
    return true;
  }
  const originalCode = readString(error, "originalCode");
  if (originalCode && RETRYABLE_SQLSTATES.has(originalCode)) {
    return true;
  }
  const message = readString(error, "message");
  if (message && RETRYABLE_TEXT.test(message)) {
    return true;
  }
  // Prisma wraps the driver error (meta.driverAdapterError.cause, or cause).
  return ["meta", "driverAdapterError", "cause"].some((key) =>
    isRetryableConflict((error as Record<string, unknown>)[key], depth + 1),
  );
}

export type ConflictRetryOptions = {
  attempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Runs `work` and re-runs it when the database reports a write conflict.
 * `work` must be the whole transaction, so each attempt starts clean.
 */
export async function withConflictRetry<T>(
  work: () => Promise<T>,
  options: ConflictRetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 25;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (attempt >= attempts || !isRetryableConflict(error)) {
        throw error;
      }
      // Exponential backoff with jitter so two retrying writers drift apart.
      const delay = baseDelayMs * 2 ** (attempt - 1);
      await sleep(delay + Math.floor(random() * delay));
    }
  }
}
