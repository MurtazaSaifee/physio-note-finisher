import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildAuthTestApp,
  createInMemoryAuthRepository,
  hashUserPassword,
} from "../../src/api/routes/auth.js";
import { isSignupAllowed, parseSignupPolicy } from "../../src/config/env.js";

const originalEnv = { ...process.env };

function setAuthEnv(): void {
  process.env.JWT_ACCESS_SECRET = "test-access-secret";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret";
  process.env.ACCESS_TOKEN_TTL_SECONDS = "900";
  process.env.REFRESH_TOKEN_TTL_SECONDS = "604800";
  process.env.BCRYPT_COST_FACTOR = "12";
  process.env.AUTH_LOGIN_RATE_LIMIT_PER_MINUTE = "5";
  process.env.AUTH_REFRESH_RATE_LIMIT_PER_MINUTE = "10";
}

function signup(app: Awaited<ReturnType<typeof buildAuthTestApp>>, email: string) {
  return app.inject({
    method: "POST",
    url: "/api/v1/auth/signup",
    payload: {
      firstName: "Mira",
      lastName: "Shah",
      email,
      password: "Clinic notes 2026!",
      acknowledgementVersion: "2026-07-17",
    },
  });
}

describe("sign-up policy", () => {
  it("is open in local mode when no allowlist is set", () => {
    expect(parseSignupPolicy({ APP_ENV: "local" })).toEqual({ mode: "open" });
  });

  it("fails closed outside local mode when no allowlist is set", () => {
    const policy = parseSignupPolicy({ APP_ENV: "production", NODE_ENV: "production" });
    expect(policy).toEqual({ mode: "allowlist", emails: new Set() });
    expect(isSignupAllowed(policy, "anyone@example.com")).toBe(false);
  });

  it("normalises allowlist entries and the checked address", () => {
    const policy = parseSignupPolicy({
      APP_ENV: "staging",
      NODE_ENV: "staging",
      AUTH_SIGNUP_ALLOWED_EMAILS: " Mira.Shah@Example.com , second@example.com,,",
    });
    expect(policy).toEqual({
      mode: "allowlist",
      emails: new Set(["mira.shah@example.com", "second@example.com"]),
    });
    expect(isSignupAllowed(policy, "  MIRA.SHAH@example.com ")).toBe(true);
    expect(isSignupAllowed(policy, "other@example.com")).toBe(false);
  });

  it("applies an allowlist in local mode when one is set", () => {
    const policy = parseSignupPolicy({
      APP_ENV: "local",
      AUTH_SIGNUP_ALLOWED_EMAILS: "mira.shah@example.com",
    });
    expect(isSignupAllowed(policy, "other@example.com")).toBe(false);
  });

  it("rejects a malformed allowlist entry without echoing it", () => {
    expect(() =>
      parseSignupPolicy({ APP_ENV: "local", AUTH_SIGNUP_ALLOWED_EMAILS: "not-an-email" }),
    ).toThrow(/AUTH_SIGNUP_ALLOWED_EMAILS: entry 1 is not a valid email/);
    expect(() =>
      parseSignupPolicy({ APP_ENV: "local", AUTH_SIGNUP_ALLOWED_EMAILS: "not-an-email" }),
    ).not.toThrow(/not-an-email/);
  });
});

describe("POST /api/v1/auth/signup with an allowlist", () => {
  beforeEach(() => {
    setAuthEnv();
    process.env.APP_ENV = "local";
    process.env.AUTH_SIGNUP_ALLOWED_EMAILS = "mira.shah@example.com";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("lets a listed email sign up", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const repository = createInMemoryAuthRepository();
    const app = await buildAuthTestApp(repository);

    const response = await signup(app, "Mira.Shah@example.com");

    expect(response.statusCode).toBe(201);
    expect(repository.usersByEmail.has("mira.shah@example.com")).toBe(true);
  });

  it("refuses an unlisted email and creates nothing", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const repository = createInMemoryAuthRepository();
    const app = await buildAuthTestApp(repository);

    const response = await signup(app, "stranger@example.com");

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: "Sign-up is by invitation only",
      code: "signup_not_allowed",
    });
    expect(repository.usersByEmail.has("stranger@example.com")).toBe(false);
    const logged = warnSpy.mock.calls.map(([line]) => String(line)).join("\n");
    expect(logged).toContain("auth.signup.not_allowed");
    expect(logged).not.toContain("stranger@example.com");
  });

  it("does not reveal whether an unlisted email already has an account", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const repository = createInMemoryAuthRepository();
    repository.usersByEmail.set("existing@example.com", {
      id: "user-1",
      clinicId: "clinic-1",
      email: "existing@example.com",
      name: "Existing User",
      emailVerified: true,
      passwordHash: await hashUserPassword("Clinic notes 2026!"),
      tokenVersion: 0,
    });
    const app = await buildAuthTestApp(repository);

    const existing = await signup(app, "existing@example.com");
    const unknown = await signup(app, "unknown@example.com");

    expect(existing.statusCode).toBe(403);
    expect(existing.json()).toEqual(unknown.json());
  });
});
