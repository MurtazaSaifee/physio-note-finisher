import { z } from "zod";


export interface LoginRequest {
  email: string;
  password: string;
}

export interface LoginUserProfile {
  id: string;
  clinicId: string;
  name: string;
  email: string;
  tokenVersion: number;
}

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  expiresInSeconds: number;
  user: LoginUserProfile;
  claims: JwtClaims;
}

export const CLINICIAN_DATA_HANDLING_ACKNOWLEDGEMENT_VERSION = "2026-07-17";

export interface EmailVerificationRequiredResponse {
  error: "email_verification_required";
  email: string;
  otpRequired: true;
}

export interface RefreshRequest {
  refreshToken: string;
}

export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  expiresInSeconds: number;
  claims: JwtClaims;
}

export interface LogoutRequest {
  refreshToken: string;
}

export interface LogoutResponse {
  revoked: boolean;
}

export interface OtpSendRequest {
  email: string;
}

export interface OtpSendResponse {
  sent: boolean;
  remainingResends?: number;
  retryAfterSeconds?: number;
  error?:
    | "otp_resend_too_soon"
    | "otp_resend_limit_reached"
    | "otp_daily_limit_reached"
    | "otp_delivery_failed";
}

export interface OtpVerifyRequest {
  email: string;
  code: string;
}

export interface SignupResponse {
  user: {
    email: string;
    emailVerified: boolean;
  };
  otpRequired: boolean;
  otpSent: boolean;
}

export interface ForgotPasswordResetRequest {
  email: string;
  code: string;
  newPassword: string;
}

export interface JwtClaims {
  sub: string;
  clinicId: string;
  sessionId: string;
  tokenVersion: number;
  iat: number;
  exp: number;
}

/**
 * Password rules, shared by the server and the app so both say the same
 * thing. Length matters most: most leaked and commonly guessed passwords are
 * shorter than 12 characters. The other checks catch the long-but-obvious
 * ones ("aaaaaaaaaaaa", "password1234", "123456789abc").
 *
 * Existing accounts with shorter passwords can still sign in; the rules
 * apply when a password is set or changed.
 */

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

const OBVIOUS_PARTS = ["password", "passw0rd", "physio", "qwerty", "asdfgh", "123456789", "abcdefgh"];

/** What is wrong with a new password, or null when it is acceptable. */
export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Use at most ${PASSWORD_MAX_LENGTH} characters`;
  }
  const lower = password.toLowerCase();
  if (new Set(lower).size < 5 || OBVIOUS_PARTS.some((part) => lower.includes(part))) {
    return "Choose a password that is harder to guess";
  }
  return null;
}

/** Shown under every new-password field before the user types, so the rules are known up front. */
export const PASSWORD_RULES_HINT = `Use at least ${PASSWORD_MIN_LENGTH} characters and choose a password that is harder to guess.`;

const requiredName = z.string().trim().min(1).max(80);

/** A password being set or changed (see passwordPolicy.ts). */
export const newPasswordSchema = z.string().superRefine((value, ctx) => {
  const problem = passwordProblem(value);
  if (problem) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  }
});

export const SignupSchema = z.object({
  firstName: requiredName,
  lastName: requiredName,
  email: z.string().trim().email(),
  password: newPasswordSchema,
  acknowledgementVersion: z.literal(CLINICIAN_DATA_HANDLING_ACKNOWLEDGEMENT_VERSION),
});

export const ProfileUpdateSchema = z.object({
  firstName: requiredName,
  lastName: requiredName,
});

export type SignupRequest = z.infer<typeof SignupSchema>;
export type ProfileUpdateRequest = z.infer<typeof ProfileUpdateSchema>;
