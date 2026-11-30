import type { FastifyReply } from "fastify";

import {
  consumeClinicAiQuota,
  quotaExceededBody,
  type ClinicQuotaKind,
} from "../../domain/limits/usageLimits.js";
import { createLogger } from "../../observability/logger.js";

const logger = createLogger({ component: "clinicQuota" });

/**
 * Counts one paid AI use for the clinic. Returns false, having sent a 429,
 * when the clinic has used today's quota. Call it after the request is
 * known to be valid, so a rejected request costs nothing.
 */
export async function enforceClinicAiQuota(
  clinicId: string,
  kind: ClinicQuotaKind,
  reply: FastifyReply,
): Promise<boolean> {
  const decision = await consumeClinicAiQuota(clinicId, kind);
  if (decision.allowed) {
    return true;
  }
  logger.warn("quota.daily_limit_reached", {
    clinicId,
    kind,
    limit: decision.limit,
  });
  await reply
    .code(429)
    .header("retry-after", String(decision.retryAfterSeconds))
    .send(quotaExceededBody(kind, decision));
  return false;
}
