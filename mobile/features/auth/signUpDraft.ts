// Keeps the name and email typed on Create Account when the physio goes back from the
// code screen. The password is never kept.
export type SignUpDraft = { firstName: string; lastName: string; email: string };

let draft: SignUpDraft | null = null;

export function rememberSignUpDraft(value: SignUpDraft): void {
  draft = value;
}

export function getSignUpDraft(): SignUpDraft | null {
  return draft;
}

export function clearSignUpDraft(): void {
  draft = null;
}
