import { prisma } from "../../data/prismaClient.js";
import { withConflictRetry } from "../../data/conflictRetry.js";

/**
 * Fixed-window usage counters, shared by every Lambda copy.
 *
 * The per-IP limits in api/middleware/rateLimit.ts live in one copy's memory,
 * so each copy counts on its own and a cold start resets them. Anything that
 * must hold across copies (daily AI quotas, failed sign-ins per account,
 * emails per day) is counted here instead: one database row per key per
 * window.
 *
 * Example: key "ai-voice:clinic-1", window 1 day. The first recording of the
 * day creates the row with count 1; the 51st finds count 50 already and is
 * refused until the next UTC day.
 */

export interface UsageStore {
  /** Adds one to the counter and returns the new count. */
  increment(key: string, windowStart: Date, expiresAt: Date): Promise<number>;
  /** Current count, 0 when the window has no row yet. */
  read(key: string, windowStart: Date): Promise<number>;
  /** Deletes rows whose window is over. Returns how many went. */
  deleteExpired(now: Date): Promise<number>;
}

export class InMemoryUsageStore implements UsageStore {
  private readonly counts = new Map<string, { count: number; expiresAtMs: number }>();

  async increment(key: string, windowStart: Date, expiresAt: Date): Promise<number> {
    const id = `${key}@${windowStart.getTime()}`;
    const current = this.counts.get(id);
    const count = (current?.count ?? 0) + 1;
    this.counts.set(id, { count, expiresAtMs: expiresAt.getTime() });
    return count;
  }

  async read(key: string, windowStart: Date): Promise<number> {
    return this.counts.get(`${key}@${windowStart.getTime()}`)?.count ?? 0;
  }

  async deleteExpired(now: Date): Promise<number> {
    let deleted = 0;
    for (const [id, value] of this.counts) {
      if (value.expiresAtMs <= now.getTime()) {
        this.counts.delete(id);
        deleted += 1;
      }
    }
    return deleted;
  }
}

export class PrismaUsageStore implements UsageStore {
  async increment(key: string, windowStart: Date, expiresAt: Date): Promise<number> {
    // Two requests bumping the same row at once conflict on DSQL; the loser
    // is re-run, so no increment is lost.
    const row = await withConflictRetry(() =>
      prisma.usageCounter.upsert({
        where: { key_windowStart: { key, windowStart } },
        create: { key, windowStart, expiresAt, count: 1 },
        update: { count: { increment: 1 } },
        select: { count: true },
      }),
    );
    return row.count;
  }

  async read(key: string, windowStart: Date): Promise<number> {
    const row = await prisma.usageCounter.findUnique({
      where: { key_windowStart: { key, windowStart } },
      select: { count: true },
    });
    return row?.count ?? 0;
  }

  async deleteExpired(now: Date): Promise<number> {
    const result = await prisma.usageCounter.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return result.count;
  }
}

let activeStore: UsageStore = new InMemoryUsageStore();

/** buildServer and the worker pick the store: the database when deployed, memory otherwise. */
export function setUsageStore(store: UsageStore): void {
  activeStore = store;
}

export function getUsageStore(): UsageStore {
  return activeStore;
}

export const MINUTE_MS = 60 * 1000;
export const DAY_MS = 24 * 60 * MINUTE_MS;

function windowFor(windowMs: number, now: Date): { start: Date; end: Date } {
  const startMs = Math.floor(now.getTime() / windowMs) * windowMs;
  return { start: new Date(startMs), end: new Date(startMs + windowMs) };
}

function secondsUntil(end: Date, now: Date): number {
  return Math.max(1, Math.ceil((end.getTime() - now.getTime()) / 1000));
}

export type UsageDecision = {
  allowed: boolean;
  count: number;
  limit: number;
  /** Seconds until the window resets. */
  retryAfterSeconds: number;
};

/** Counts one use and says whether it was within the limit. */
export async function consumeUsage(input: {
  key: string;
  windowMs: number;
  limit: number;
  now?: Date;
}): Promise<UsageDecision> {
  const now = input.now ?? new Date();
  const { start, end } = windowFor(input.windowMs, now);
  const count = await activeStore.increment(input.key, start, end);
  return {
    allowed: count <= input.limit,
    count,
    limit: input.limit,
    retryAfterSeconds: secondsUntil(end, now),
  };
}

/** Reads the current count without adding to it. */
export async function peekUsage(input: {
  key: string;
  windowMs: number;
  limit: number;
  now?: Date;
}): Promise<UsageDecision> {
  const now = input.now ?? new Date();
  const { start, end } = windowFor(input.windowMs, now);
  const count = await activeStore.read(input.key, start);
  return {
    allowed: count < input.limit,
    count,
    limit: input.limit,
    retryAfterSeconds: secondsUntil(end, now),
  };
}

function envLimit(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * The limits. A busy clinician records 15-25 sessions a day, so the AI
 * quotas leave room for that plus retries and regenerations, while capping
 * what a stolen login could spend.
 */
export const usageLimits = {
  /** Recordings started (and failed jobs retried) per clinic per UTC day. */
  voiceJobsPerClinicPerDay: () => envLimit("AI_DAILY_VOICE_JOBS_PER_CLINIC", 50),
  /** SOAP drafts, section regenerations and patient summaries per clinic per UTC day. */
  textGenerationsPerClinicPerDay: () => envLimit("AI_DAILY_TEXT_GENERATIONS_PER_CLINIC", 200),
  /** Wrong passwords per email address before sign-in pauses for the rest of the 15 minutes. */
  failedSignInsPerEmail: 10,
  failedSignInWindowMs: 15 * MINUTE_MS,
  /** Verification-code emails per account per UTC day. */
  codeEmailsPerAccountPerDay: 10,
  /**
   * All emails the app sends per UTC day. SES sandbox allows 200 for the
   * whole AWS account; stopping at 150 leaves room for AWS's own mail.
   */
  emailsPerDay: () => envLimit("EMAILS_PER_DAY_LIMIT", 150),
} as const;

export type ClinicQuotaKind = "voice" | "text";

/** Counts one AI use for a clinic against its daily quota. */
export async function consumeClinicAiQuota(
  clinicId: string,
  kind: ClinicQuotaKind,
  now?: Date,
): Promise<UsageDecision> {
  return consumeUsage({
    key: `ai-${kind}:${clinicId}`,
    windowMs: DAY_MS,
    limit:
      kind === "voice"
        ? usageLimits.voiceJobsPerClinicPerDay()
        : usageLimits.textGenerationsPerClinicPerDay(),
    ...(now ? { now } : {}),
  });
}

/** The 429 body the app shows when a daily quota is used up. */
export function quotaExceededBody(kind: ClinicQuotaKind, decision: UsageDecision) {
  const what = kind === "voice" ? "voice recordings" : "AI drafts";
  return {
    error: "daily_limit_reached",
    message: `This clinic has used today's ${decision.limit} ${what}. The limit resets at 05:30 IST.`,
    retryAfterSeconds: decision.retryAfterSeconds,
  };
}
