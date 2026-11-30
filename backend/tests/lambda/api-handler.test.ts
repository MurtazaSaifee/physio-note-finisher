import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createInMemoryAuthRepository } from "../../src/api/routes/auth.js";
import { createInMemoryGoogleCalendarQueue } from "../../src/domain/google-calendar/googleCalendarQueue.js";
import { createApiHandler, isSecureLambdaRequest } from "../../src/lambda/api.js";
import { buildServer } from "../../src/server.js";
import { createInMemoryStageQueue } from "../../src/workers/voiceWorker.js";

const savedEnv = { ...process.env };

/** A minimal API Gateway HTTP API (payload v2) event. */
function httpEvent(input: {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawQueryString?: string;
}): APIGatewayProxyEventV2 {
  return {
    version: "2.0",
    routeKey: "$default",
    rawPath: input.path,
    rawQueryString: input.rawQueryString ?? "",
    headers: {
      host: "api.example.test",
      "x-forwarded-proto": "https",
      ...(input.body ? { "content-type": "application/json" } : {}),
      ...input.headers,
    },
    requestContext: {
      accountId: "test-account",
      apiId: "test",
      domainName: "api.example.test",
      domainPrefix: "api",
      http: {
        method: input.method,
        path: input.path,
        protocol: "HTTP/1.1",
        sourceIp: "203.0.113.7",
        userAgent: "vitest",
      },
      requestId: "req-1",
      routeKey: "$default",
      stage: "$default",
      time: "26/Nov/2026:10:00:00 +0000",
      timeEpoch: 0,
    },
    ...(input.body ? { body: JSON.stringify(input.body), isBase64Encoded: false } : {}),
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2;
}

const context = {} as Context;

async function buildStagingApp() {
  return buildServer({
    nodeEnv: "staging",
    repository: createInMemoryAuthRepository(),
    queue: createInMemoryStageQueue(),
    googleCalendarQueue: createInMemoryGoogleCalendarQueue(),
    exportQueue: { add: async () => ({ id: "export-1" }) },
    isSecureRequest: isSecureLambdaRequest,
  });
}

describe("API Lambda handler", () => {
  beforeEach(() => {
    Object.assign(process.env, {
      APP_ENV: "staging",
      NODE_ENV: "staging",
      JWT_ACCESS_SECRET: "a".repeat(48),
      JWT_REFRESH_SECRET: "b".repeat(48),
      ACCESS_TOKEN_TTL_SECONDS: "900",
      REFRESH_TOKEN_TTL_SECONDS: "604800",
      BCRYPT_COST_FACTOR: "8",
      AUTH_LOGIN_RATE_LIMIT_PER_MINUTE: "100",
      AUTH_REFRESH_RATE_LIMIT_PER_MINUTE: "100",
      AUTH_SIGNUP_ALLOWED_EMAILS: "",
    });
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("serves a request from an API Gateway event and builds the app only once", async () => {
    let builds = 0;
    const handler = createApiHandler(async () => {
      builds += 1;
      return buildStagingApp();
    });

    const first = await handler(httpEvent({ method: "GET", path: "/health" }), context);
    const second = await handler(httpEvent({ method: "GET", path: "/health" }), context);

    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ status: "ok" });
    expect(second.statusCode).toBe(200);
    expect(builds).toBe(1);
  });

  it("passes JSON bodies through and returns the route's status and body", async () => {
    const handler = createApiHandler(buildStagingApp);

    const response = await handler(
      httpEvent({
        method: "POST",
        path: "/api/v1/auth/signup",
        body: {
          firstName: "Mira",
          lastName: "Shah",
          email: "mira@example.com",
          password: "Clinic notes 2026!",
          acknowledgementVersion: "2026-07-17",
        },
      }),
      context,
    );

    // Staging with an empty allowlist refuses every sign-up.
    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toEqual({
      error: "Sign-up is by invitation only",
      code: "signup_not_allowed",
    });
  });

  it("refuses a request that did not come over HTTPS", async () => {
    const handler = createApiHandler(buildStagingApp);

    const response = await handler(
      httpEvent({ method: "GET", path: "/health", headers: { "x-forwarded-proto": "http" } }),
      context,
    );

    expect(response.statusCode).toBe(403);
    expect(JSON.parse(response.body)).toEqual({ error: "HTTPS required" });
  });

  it("retries start-up on the next request after a failed cold start", async () => {
    let attempts = 0;
    const handler = createApiHandler(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error("SSM unavailable");
      }
      return buildStagingApp();
    });

    await expect(handler(httpEvent({ method: "GET", path: "/health" }), context)).rejects.toThrow(
      "SSM unavailable",
    );
    const response = await handler(httpEvent({ method: "GET", path: "/health" }), context);
    expect(response.statusCode).toBe(200);
    expect(attempts).toBe(2);
  });
});
