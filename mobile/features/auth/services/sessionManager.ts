import type {
  LoginRequest,
  LogoutRequest,
  RefreshRequest,
} from "../../../../shared/contracts/auth";
import {
  clearRefreshToken,
  getRefreshToken,
  saveRefreshToken,
} from "../storage/refreshTokenStore";
import type { AuthApi } from "./authApi";
import {
  clearOfflinePhiData,
  getOfflineOwner,
  setOfflineOwner,
} from "../../offline/storage/queueStore";
import { markSessionExpired } from "../sessionNotice";

type SessionStatus = "loading" | "authenticated" | "unauthenticated";

type SessionTokens = {
  accessToken: string;
  refreshToken: string;
};

export type AuthSessionTokens = SessionTokens;

type SessionAuthApi = Pick<AuthApi, "login" | "refresh" | "logout">;

type SessionManagerDependencies = {
  authApi: SessionAuthApi;
  onStateChange?: (status: SessionStatus) => void;
};

type UnauthorizedLikeError = {
  status?: number;
};

function isUnauthorizedError(error: unknown): error is UnauthorizedLikeError {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as UnauthorizedLikeError).status === 401
  );
}

// A 4xx answer (other than timeout or rate limit) means the server refused the
// refresh token. Anything else, such as no network or a 5xx, may pass.
function isRejectedByServer(error: unknown): boolean {
  const status =
    typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  );
}

export class SessionManager {
  private readonly authApi: SessionAuthApi;
  private readonly onStateChange?: (status: SessionStatus) => void;
  private accessToken: string | null = null;
  private state: SessionStatus = "unauthenticated";
  private readonly maxRefreshRetries = 1;
  private refreshInFlight: Promise<boolean> | null = null;

  constructor(dependencies: SessionManagerDependencies) {
    this.authApi = dependencies.authApi;
    if (dependencies.onStateChange !== undefined) {
      this.onStateChange = dependencies.onStateChange;
    }
  }

  getState(): SessionStatus {
    return this.state;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  async signIn(email: string, password: string): Promise<void> {
    const payload: LoginRequest = { email, password };
    const response = await this.authApi.login(payload);
    // Unsent notes survive an expired sign-in, but only for the same clinician.
    const owner = email.trim().toLowerCase();
    const previousOwner = getOfflineOwner();
    if (previousOwner && previousOwner !== owner) {
      clearOfflinePhiData();
    }
    setOfflineOwner(owner);
    await this.applySessionTokens({
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
    });
  }

  async applyTokens(tokens: AuthSessionTokens): Promise<void> {
    // A brand-new account never owns notes left on the phone.
    clearOfflinePhiData();
    await this.applySessionTokens(tokens);
  }

  async signOut(): Promise<void> {
    const refreshToken = await getRefreshToken();

    try {
      if (refreshToken) {
        const payload: LogoutRequest = { refreshToken };
        await this.authApi.logout(payload);
      }
    } finally {
      await this.forceUnauthenticated(true);
    }
  }

  async restoreSession(): Promise<SessionStatus> {
    this.setState("loading");

    try {
      if (!(await this.refreshAccessToken())) {
        await this.forceUnauthenticated();
      }
    } catch {
      // No network at start-up. Stay signed in so queued offline edits are
      // kept; the first request once online refreshes the access token.
      this.setState("authenticated");
    }

    return this.state;
  }

  async runAuthenticatedRequest<TResult>(
    request: (accessToken: string) => Promise<TResult>,
  ): Promise<TResult> {
    if (!this.accessToken) {
      if (this.state !== "authenticated") {
        throw new Error("Unauthenticated");
      }
      await this.refreshOrThrowUnauthenticated();
    }

    try {
      return await request(this.accessToken!);
    } catch (error) {
      if (!isUnauthorizedError(error)) {
        throw error;
      }

      await this.refreshOrThrowUnauthenticated();
      return request(this.accessToken!);
    }
  }

  private async refreshOrThrowUnauthenticated(): Promise<void> {
    const refreshed = await this.refreshAccessToken();
    if (!refreshed || !this.accessToken) {
      throw new Error("Unauthenticated");
    }
  }

  // Refresh tokens work once: the server treats a reused one as stolen and
  // ends every session. Requests that hit 401 together share one refresh.
  private refreshAccessToken(): Promise<boolean> {
    this.refreshInFlight ??= this.refreshAccessTokenWithRetry().finally(() => {
      this.refreshInFlight = null;
    });
    return this.refreshInFlight;
  }

  // Resolves false (and signs out) when the server rejects the refresh token.
  // Throws the network error when the server could not be reached, keeping
  // the session and the offline queue.
  private async refreshAccessTokenWithRetry(): Promise<boolean> {
    const refreshToken = await getRefreshToken();
    if (!refreshToken) {
      return false;
    }

    for (let attempt = 0; ; attempt += 1) {
      try {
        const payload: RefreshRequest = { refreshToken };
        const response = await this.authApi.refresh(payload);

        await this.applySessionTokens({
          accessToken: response.accessToken,
          refreshToken: response.refreshToken,
        });

        return true;
      } catch (error) {
        if (isRejectedByServer(error)) {
          markSessionExpired();
          await this.forceUnauthenticated();
          return false;
        }
        if (attempt >= this.maxRefreshRetries) {
          throw error;
        }
      }
    }
  }

  private async applySessionTokens(tokens: SessionTokens): Promise<void> {
    this.accessToken = tokens.accessToken;
    await saveRefreshToken(tokens.refreshToken);
    this.setState("authenticated");
  }

  // Only a deliberate Log Out deletes unsent notes. When the sign-in just
  // expires they stay on the phone for the same clinician.
  private async forceUnauthenticated(wipeLocalNotes = false): Promise<void> {
    this.accessToken = null;
    this.setState("unauthenticated");

    try {
      await clearRefreshToken();
    } catch {
      // The server-side logout or failed refresh has already invalidated the
      // session. Never retain an authenticated in-memory state because local
      // secure storage is temporarily unavailable.
    }

    try {
      if (wipeLocalNotes) clearOfflinePhiData();
    } catch {
      // Keep logout fail-closed in memory even if best-effort local cleanup
      // encounters a device storage error.
    }
  }

  private setState(nextState: SessionStatus): void {
    this.state = nextState;
    if (this.onStateChange) {
      this.onStateChange(nextState);
    }
  }
}
