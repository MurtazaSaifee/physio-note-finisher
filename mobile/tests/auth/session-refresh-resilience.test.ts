import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearRefreshToken,
  getRefreshToken,
  setSecureStoreImplementation,
} from "../../features/auth/storage/refreshTokenStore";
import { SessionManager } from "../../features/auth/services/sessionManager";
import {
  clearQueue,
  getQueuedChanges,
  saveQueuedChange,
} from "../../features/offline/storage/queueStore";

// A fake auth server that behaves like the real one: each refresh token works
// once, and presenting a used one is treated as theft, which revokes every
// session of the user.
function createRotatingAuthServer() {
  let generation = 1;
  let allSessionsRevoked = false;
  let reachable = true;

  const rejection = () => Object.assign(new Error("Invalid refresh token"), { status: 401 });

  const refresh = vi.fn(async ({ refreshToken }: { refreshToken: string }) => {
    await Promise.resolve();
    if (!reachable) {
      throw new TypeError("Network request failed");
    }
    if (allSessionsRevoked || refreshToken !== `refresh-${generation}`) {
      allSessionsRevoked = true;
      throw rejection();
    }
    generation += 1;
    return {
      accessToken: `access-${generation}`,
      refreshToken: `refresh-${generation}`,
    };
  });

  return {
    authApi: {
      login: vi.fn(async () => ({ accessToken: "access-1", refreshToken: "refresh-1" })),
      refresh,
      logout: vi.fn(async () => ({ revoked: true })),
    },
    refresh,
    currentAccessToken: () => `access-${generation}`,
    setReachable(next: boolean) {
      reachable = next;
    },
    get allSessionsRevoked() {
      return allSessionsRevoked;
    },
  };
}

function protectedCall(server: ReturnType<typeof createRotatingAuthServer>) {
  return async (accessToken: string) => {
    await Promise.resolve();
    if (accessToken !== server.currentAccessToken()) {
      throw Object.assign(new Error("Unauthorized"), { status: 401 });
    }
    return "ok";
  };
}

function queueNoteEdit(): void {
  saveQueuedChange({
    id: "offline-edit-1",
    type: "noteEdit",
    sessionId: "session-1",
    patientId: "patient-1",
    sections: { subjective: "Edited offline", objective: "", assessment: "", plan: "" },
    timestamp: Date.now(),
  });
}

describe("session refresh resilience", () => {
  beforeEach(async () => {
    let persistedValue: string | null = null;
    setSecureStoreImplementation({
      setItemAsync: vi.fn(async (_key, value) => {
        persistedValue = value;
      }),
      getItemAsync: vi.fn(async () => persistedValue),
      deleteItemAsync: vi.fn(async () => {
        persistedValue = null;
      }),
    });
    await clearRefreshToken();
    clearQueue();
  });

  it("refreshes once when several requests find the access token expired together", async () => {
    const server = createRotatingAuthServer();
    const manager = new SessionManager({ authApi: server.authApi });
    await manager.signIn("clinician@example.com", "password123");

    // The access token expires; the next screen fires three requests at once.
    await server.authApi.refresh({ refreshToken: "refresh-1" }).then((tokens) =>
      manager.applyTokens({ accessToken: "access-stale", refreshToken: tokens.refreshToken }),
    );
    server.refresh.mockClear();

    const results = await Promise.all([
      manager.runAuthenticatedRequest(protectedCall(server)),
      manager.runAuthenticatedRequest(protectedCall(server)),
      manager.runAuthenticatedRequest(protectedCall(server)),
    ]);

    expect(results).toEqual(["ok", "ok", "ok"]);
    expect(server.refresh).toHaveBeenCalledTimes(1);
    expect(server.allSessionsRevoked).toBe(false);
    expect(manager.getState()).toBe("authenticated");
  });

  it("keeps the session and queued offline edits when the app starts with no network", async () => {
    const server = createRotatingAuthServer();
    await new SessionManager({ authApi: server.authApi }).signIn(
      "clinician@example.com",
      "password123",
    );
    queueNoteEdit();

    // Cold start in airplane mode.
    server.setReachable(false);
    const restarted = new SessionManager({ authApi: server.authApi });
    await restarted.restoreSession();

    expect(restarted.getState()).toBe("authenticated");
    expect(await getRefreshToken()).toBe("refresh-1");
    expect(getQueuedChanges()).toHaveLength(1);

    // Back online: the first request refreshes silently and succeeds.
    server.setReachable(true);
    await expect(restarted.runAuthenticatedRequest(protectedCall(server))).resolves.toBe("ok");
    expect(getQueuedChanges()).toHaveLength(1);
  });

  it("keeps queued offline edits when the network drops during a refresh", async () => {
    const server = createRotatingAuthServer();
    const manager = new SessionManager({ authApi: server.authApi });
    await manager.signIn("clinician@example.com", "password123");
    await manager.applyTokens({ accessToken: "access-stale", refreshToken: "refresh-1" });
    queueNoteEdit();

    server.setReachable(false);
    await expect(manager.runAuthenticatedRequest(protectedCall(server))).rejects.toThrow(
      /Network request failed/,
    );

    expect(manager.getState()).toBe("authenticated");
    expect(await getRefreshToken()).toBe("refresh-1");
    expect(getQueuedChanges()).toHaveLength(1);
  });

  it("signs out when the server rejects a revoked or replayed refresh token", async () => {
    const server = createRotatingAuthServer();
    const manager = new SessionManager({ authApi: server.authApi });
    await manager.signIn("clinician@example.com", "password123");

    // Someone else used this refresh token first (a replay).
    await server.authApi.refresh({ refreshToken: "refresh-1" });
    await manager.applyTokens({ accessToken: "access-stale", refreshToken: "refresh-1" });

    await expect(manager.runAuthenticatedRequest(protectedCall(server))).rejects.toThrow(
      /Unauthenticated/,
    );
    expect(manager.getState()).toBe("unauthenticated");
    expect(await getRefreshToken()).toBeNull();
  });
});
