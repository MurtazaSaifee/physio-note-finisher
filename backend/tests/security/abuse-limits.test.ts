import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildAuthTestApp,
  createInMemoryAuthRepository,
  hashUserPassword,
} from "../../src/api/routes/auth.js";
import { registerVoiceRoutes } from "../../src/api/routes/voice.js";
import { issueTokenPair } from "../../src/domain/auth/tokenService.js";
import {
  consumeUsage,
  InMemoryUsageStore,
  setUsageStore,
} from "../../src/domain/limits/usageLimits.js";
import {
  CLINICIAN_DATA_HANDLING_ACKNOWLEDGEMENT_VERSION,
  passwordProblem,
} from "../../../shared/contracts/auth.js";

// The voice upload route checks patient AI consent first; every patient here has it.
vi.mock("../../src/data/prismaClient.js", () => ({
  prisma: {
    patientConsent: {
      findFirst: vi.fn(async () => ({
        id: "consent-1",
        clinicId: "clinic-1",
        patientId: "patient-1",
        type: "recording_ai_processing",
        status: "active",
        source: "clinician_confirmed_mobile",
        consentTextVersion: "v1-2026",
        consentedAt: new Date(),
        revokedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    },
  },
}));

const originalEnv = { ...process.env };

function setAuthEnv(): void {
  process.env.JWT_ACCESS_SECRET = "test-access-secret";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  process.env.ACCESS_TOKEN_TTL_SECONDS = "900";
  process.env.REFRESH_TOKEN_TTL_SECONDS = "604800";
  process.env.BCRYPT_COST_FACTOR = "8";
  process.env.AUTH_LOGIN_RATE_LIMIT_PER_MINUTE = "5";
  process.env.AUTH_REFRESH_RATE_LIMIT_PER_MINUTE = "10";
}

/** Every request from a different IP: the per-IP limit never applies, only the per-account one. */
let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

async function addVerifiedUser(
  repository: ReturnType<typeof createInMemoryAuthRepository>,
  password = "correct horse battery",
) {
  repository.usersByEmail.set("clinician@example.com", {
    id: "user-1",
    clinicId: "clinic-1",
    email: "clinician@example.com",
    name: "Dr Physio",
    emailVerified: true,
    passwordHash: await hashUserPassword(password),
    tokenVersion: 0,
  });
}

beforeEach(() => {
  setAuthEnv();
  setUsageStore(new InMemoryUsageStore());
});

afterEach(() => {
  vi.useRealTimers();
  process.env = { ...originalEnv };
});

describe("usage counters", () => {
  it("allow up to the limit in a window and start again in the next one", async () => {
    const t0 = new Date("2026-11-27T10:00:00Z");
    const use = (now: Date) => consumeUsage({ key: "k", windowMs: 60_000, limit: 2, now });

    expect((await use(t0)).allowed).toBe(true);
    expect((await use(t0)).allowed).toBe(true);
    const third = await use(t0);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBe(60);

    expect((await use(new Date(t0.getTime() + 60_000))).allowed).toBe(true);
  });
});

describe("sign-in pause (wrong passwords counted per account, across IPs)", () => {
  it("pauses sign-in after 10 wrong passwords, even for the right password", async () => {
    const repository = createInMemoryAuthRepository();
    await addVerifiedUser(repository);
    const app = await buildAuthTestApp(repository);
    const login = (password: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: nextIp(),
        payload: { email: "clinician@example.com", password },
      });

    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await login("wrong password guess")).statusCode).toBe(401);
    }

    const paused = await login("correct horse battery");
    expect(paused.statusCode).toBe(429);
    expect(paused.json()).toMatchObject({ error: "too_many_sign_in_attempts" });
    expect(paused.json().message).toMatch(/Try again in \d+ minutes/);
    expect(paused.headers["retry-after"]).toBeDefined();
  });

  it("treats an unknown email the same way, so the pause does not reveal accounts", async () => {
    const repository = createInMemoryAuthRepository();
    const app = await buildAuthTestApp(repository);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: nextIp(),
        payload: { email: "nobody@example.com", password: "wrong password guess" },
      });
      expect(response.statusCode).toBe(401);
    }

    const paused = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: nextIp(),
      payload: { email: "nobody@example.com", password: "wrong password guess" },
    });
    expect(paused.statusCode).toBe(429);
  });

  it("emails the account owner once when sign-in is paused", async () => {
    const repository = createInMemoryAuthRepository();
    await addVerifiedUser(repository);
    const app = await buildAuthTestApp(repository);
    const writes: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });

    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          remoteAddress: nextIp(),
          payload: { email: "clinician@example.com", password: "wrong password guess" },
        });
      }
    } finally {
      spy.mockRestore();
    }

    const notices = writes.filter((line) => line.startsWith("[local-email-notice]"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("Sign-in paused");
  });
});

describe("verification codes", () => {
  it("answers an unknown email exactly like a first successful send", async () => {
    const repository = createInMemoryAuthRepository({ captureOtpCodes: true });
    await addVerifiedUser(repository);
    const app = await buildAuthTestApp(repository);
    const send = (email: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/forgot-password/initiate",
        remoteAddress: nextIp(),
        payload: { email },
      });

    const known = await send("clinician@example.com");
    const unknown = await send("nobody@example.com");

    expect(unknown.statusCode).toBe(known.statusCode);
    expect(unknown.json()).toEqual(known.json());
  });

  it("starts the resend count again once the last code has expired (no permanent lockout)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = new Date("2026-11-27T10:00:00Z").getTime();
    vi.setSystemTime(t0);
    const repository = createInMemoryAuthRepository({ captureOtpCodes: true });
    await addVerifiedUser(repository);
    const app = await buildAuthTestApp(repository);
    const initiate = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/auth/forgot-password/initiate",
        remoteAddress: nextIp(),
        payload: { email: "clinician@example.com" },
      });

    // First code, then three resends a minute apart: the limit is reached.
    for (let send = 0; send < 4; send += 1) {
      vi.setSystemTime(t0 + send * 61_000);
      expect((await initiate()).json().sent).toBe(true);
    }
    vi.setSystemTime(t0 + 4 * 61_000);
    expect((await initiate()).json()).toMatchObject({ sent: false, error: "otp_resend_limit_reached" });

    // Before the fix this stayed "limit reached" for good. Once the code expires, it is not.
    vi.setSystemTime(t0 + 15 * 60_000);
    const afterExpiry = (await initiate()).json();
    expect(afterExpiry).toMatchObject({ sent: true, remainingResends: 3 });
  });

  it("stops sending code emails after 10 a day for one account", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = new Date("2026-11-27T01:00:00Z").getTime();
    const repository = createInMemoryAuthRepository({ captureOtpCodes: true });
    await addVerifiedUser(repository);
    const app = await buildAuthTestApp(repository);

    // Each round: ask for a code, then 5 wrong guesses lock it, which
    // allows a fresh code. Without a daily cap this loop never ends.
    const results: Array<Record<string, unknown>> = [];
    for (let round = 0; round < 11; round += 1) {
      vi.setSystemTime(t0 + round * 61_000);
      const sent = await app.inject({
        method: "POST",
        url: "/api/v1/auth/forgot-password/initiate",
        remoteAddress: nextIp(),
        payload: { email: "clinician@example.com" },
      });
      results.push(sent.json());
      for (let guess = 0; guess < 5; guess += 1) {
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/forgot-password/reset",
          remoteAddress: nextIp(),
          payload: { email: "clinician@example.com", code: "000000", newPassword: "a brand new passphrase" },
        });
      }
    }

    expect(results.slice(0, 10).every((result) => result.sent === true)).toBe(true);
    expect(results[10]).toMatchObject({ sent: false, error: "otp_daily_limit_reached" });
  });
});

describe("password rules for new passwords", () => {
  it.each([
    ["short1!", /at least 12/],
    ["aaaaaaaaaaaaaaaa", /harder to guess/],
    ["MyPassword2026!", /harder to guess/],
    ["123456789abc", /harder to guess/],
  ])("rejects %s", (password, message) => {
    expect(passwordProblem(password)).toMatch(message);
  });

  it("accepts a long passphrase", () => {
    expect(passwordProblem("correct horse battery")).toBeNull();
  });

  it("refuses sign-up with an 8-character password", async () => {
    const app = await buildAuthTestApp(createInMemoryAuthRepository());
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      payload: {
        firstName: "New",
        lastName: "Clinician",
        email: "new@example.com",
        password: "Passw0rd",
        acknowledgementVersion: CLINICIAN_DATA_HANDLING_ACKNOWLEDGEMENT_VERSION,
      },
    });
    expect(response.statusCode).toBe(400);
  });
});

describe("daily AI quota per clinic", () => {
  async function buildVoiceApp(): Promise<FastifyInstance> {
    const app = Fastify();
    registerVoiceRoutes(app);
    await app.ready();
    return app;
  }

  it("refuses the 51st recording of the day with a message the app can show", async () => {
    const app = await buildVoiceApp();
    const accessToken = issueTokenPair({
      sub: "user-1",
      clinicId: "clinic-1",
      sessionId: "session-1",
      tokenVersion: 1,
    }).accessToken;
    const startUpload = () =>
      app.inject({
        method: "POST",
        url: "/api/v1/voice/uploads",
        headers: { authorization: `Bearer ${accessToken}`, "x-clinic-id": "clinic-1" },
        payload: {
          clinicId: "clinic-1",
          patientId: "patient-1",
          mimeType: "audio/m4a",
          fileName: "recap.m4a",
          fileSizeBytes: 400_000,
          durationSeconds: 60,
        },
      });

    for (let upload = 0; upload < 50; upload += 1) {
      expect((await startUpload()).statusCode).toBe(201);
    }
    const refused = await startUpload();
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toMatchObject({ error: "daily_limit_reached" });
    expect(refused.json().message).toContain("50 voice recordings");
  });
});
