import { describe, expect, it } from "vitest";

import {
  GENERIC_UNEXPECTED_ERROR_MESSAGE,
  NETWORK_ERROR_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SERVER_ERROR_MESSAGE,
  getUserSafeErrorMessage,
} from "../../features/ui/userFacingErrors";

function httpError(status: number, message = `HTTP ${status}`): Error {
  return Object.assign(new Error(message), { status });
}

describe("getUserSafeErrorMessage", () => {
  it("shows the server's AI-unavailable message as is", () => {
    const message = "AI service is unavailable. Please try again later.";
    expect(getUserSafeErrorMessage(new Error(message))).toBe(message);
  });

  it("hides any other server text behind the generic message", () => {
    expect(getUserSafeErrorMessage(new Error("relation \"Patient\" does not exist"))).toBe(
      GENERIC_UNEXPECTED_ERROR_MESSAGE,
    );
  });

  it("says the connection failed when the request never reached the server", () => {
    const fallback = "We could not sign you in. Check your email and password, then try again.";
    expect(getUserSafeErrorMessage(new TypeError("Network request failed"), fallback)).toBe(
      NETWORK_ERROR_MESSAGE,
    );
    expect(getUserSafeErrorMessage(new TypeError("Failed to fetch"), fallback)).toBe(
      NETWORK_ERROR_MESSAGE,
    );
  });

  it("says to wait when rate limited, and blames the server for 5xx", () => {
    expect(getUserSafeErrorMessage(httpError(429))).toBe(RATE_LIMITED_MESSAGE);
    expect(getUserSafeErrorMessage(httpError(503))).toBe(SERVER_ERROR_MESSAGE);
    expect(getUserSafeErrorMessage(httpError(502, "Bad Gateway"))).toBe(SERVER_ERROR_MESSAGE);
  });

  it("keeps the caller's fallback for other 4xx without a known message", () => {
    expect(getUserSafeErrorMessage(httpError(400, "Invalid auth payload"), "Check the form.")).toBe(
      "Check the form.",
    );
  });
});
