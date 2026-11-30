// Remembers that the last sign-in ended by itself (expired), not by Log Out,
// so the sign-in screen can say so.
let expired = false;

export function markSessionExpired(): void {
  expired = true;
}

export function takeSessionExpired(): boolean {
  const value = expired;
  expired = false;
  return value;
}

// One line for the sign-in screen after something the physio just did,
// for example "Password changed. Sign in with your new password."
let signInNotice: string | null = null;

export function setSignInNotice(text: string): void {
  signInNotice = text;
}

export function takeSignInNotice(): string | null {
  const value = signInNotice;
  signInNotice = null;
  return value;
}
