import { assertRuntimeEnvConsistency, parseAppEnv, parseSecurityEnv } from "../config/env.js";
import { applyManagedSecrets, LAMBDA_MANAGED_SECRET_KEYS } from "../config/secrets.js";

/**
 * Checks shared by both Lambda functions, run once per cold start before any
 * request is served. A misconfigured function fails at start-up, where the
 * deploy smoke test sees it, rather than on a clinician's first request.
 */
export function assertLambdaRuntimeEnv(source: NodeJS.ProcessEnv = process.env): void {
  const appEnv = parseAppEnv(source);
  if (appEnv === "local") {
    throw new Error("Lambda functions run only with APP_ENV staging or production");
  }
  assertRuntimeEnvConsistency(source);

  const issues: string[] = [];
  if (source.JOB_DISPATCH?.trim() !== "lambda") {
    issues.push("JOB_DISPATCH must be lambda");
  }
  if (!source.WORKER_FUNCTION_NAME?.trim()) {
    issues.push("WORKER_FUNCTION_NAME is required");
  }
  if (!source.DATABASE_URL?.trim()) {
    issues.push("DATABASE_URL is required");
  }
  if (source.DATABASE_AUTH?.trim() !== "dsql-iam") {
    issues.push("DATABASE_AUTH must be dsql-iam");
  }
  // Without a bucket the app falls back to local files, which on Lambda
  // would land in a sandbox's /tmp and vanish.
  if (!source.S3_BUCKET?.trim() || !source.S3_REGION?.trim()) {
    issues.push("S3_BUCKET and S3_REGION are required");
  }
  // request.ip must be the source IP API Gateway reports. Trusting proxy
  // headers would let a caller pick its own IP and dodge rate limits.
  if (source.TRUST_PROXY?.trim() === "true") {
    issues.push("TRUST_PROXY must not be true on Lambda");
  }
  if (issues.length > 0) {
    throw new Error(`Invalid Lambda configuration: ${issues.join("; ")}`);
  }
}

/** Loads secrets from SSM into process.env and validates the result. */
export async function prepareLambdaRuntime(): Promise<void> {
  assertLambdaRuntimeEnv();
  await applyManagedSecrets(parseAppEnv(), LAMBDA_MANAGED_SECRET_KEYS);
  parseSecurityEnv();
}

/**
 * Memoises an async start-up step per sandbox. A failed start-up is not
 * cached, so the next invocation tries again instead of failing forever.
 */
export function once<T>(init: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => {
    pending ??= init().catch((error: unknown) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
