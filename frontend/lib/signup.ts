/**
 * Framework-free sign-up helpers (unit-tested): input checks, the password strength
 * hint, friendly error text, and the session / no-session branching that depends on
 * whether "Confirm email" is on in Supabase.
 */

import { MIN_PASSWORD_LENGTH } from "./auth";

/** The subset of a Supabase auth error we read. */
export type AuthErrorLike = { message?: string; code?: string; status?: number } | null | undefined;

const hasAny = (m: string, parts: string[]) => parts.some((p) => m.includes(p));

/** Map a Supabase `signUp` / `resend` error to text a person can act on. */
export function friendlySignUpError(error: AuthErrorLike): string {
  const code = (error?.code || "").toLowerCase();
  const m = (error?.message || "").toLowerCase();

  if (
    code === "signup_disabled" ||
    code === "email_provider_disabled" ||
    hasAny(m, [
      "signups not allowed",
      "signup is disabled",
      "signups are disabled",
      "email signups are disabled",
    ])
  )
    return "Sign-up is currently turned off — contact the site owner.";
  if (
    code === "user_already_exists" ||
    code === "email_exists" ||
    hasAny(m, ["already registered", "already been registered", "already exists"])
  )
    return "An account with this email already exists. Sign in instead, or reset your password.";
  if (code === "weak_password" || hasAny(m, ["weak password", "password should", "password is too weak"]))
    return `That password is too weak. Use at least ${MIN_PASSWORD_LENGTH} characters and avoid common passwords.`;
  if (
    code.startsWith("over_") ||
    error?.status === 429 ||
    hasAny(m, ["rate limit", "too many", "security purposes"])
  )
    return "Too many sign-up attempts or emails right now. Wait a few minutes and try again.";
  if (code === "email_address_invalid" || hasAny(m, ["invalid email", "email address", "is invalid"]))
    return "That email address doesn't look right. Check it and try again.";
  if (hasAny(m, ["fetch", "network"])) return "Couldn't reach the sign-up service. Check your connection.";
  return error?.message || "Sign-up failed. Please try again.";
}

/** Map a Supabase `signInWithPassword` error (the login form). */
export function friendlySignInError(error: AuthErrorLike): string {
  const code = (error?.code || "").toLowerCase();
  const m = (error?.message || "").toLowerCase();
  if (code === "invalid_credentials" || hasAny(m, ["invalid login", "invalid credentials"]))
    return "That email and password don't match an account.";
  if (code === "email_not_confirmed" || m.includes("email not confirmed"))
    return "This account hasn't been confirmed yet. Open the confirmation link we emailed you, or send a new one below.";
  if (code.startsWith("over_") || error?.status === 429 || hasAny(m, ["rate limit", "too many"]))
    return "Too many attempts. Wait a minute and try again.";
  if (hasAny(m, ["fetch", "network"])) return "Couldn't reach the sign-in service. Check your connection.";
  return error?.message || "Sign-in failed. Please try again.";
}

/** True when a sign-in error means "confirm your email first" (offer a resend). */
export function isEmailNotConfirmed(error: AuthErrorLike): boolean {
  return (
    (error?.code || "").toLowerCase() === "email_not_confirmed" ||
    (error?.message || "").toLowerCase().includes("email not confirmed")
  );
}

export type PasswordStrength = { score: 0 | 1 | 2 | 3; label: string };

/** A light hint, not a policy: Supabase enforces the real rules. */
export function passwordStrength(password: string): PasswordStrength {
  if (!password) return { score: 0, label: `At least ${MIN_PASSWORD_LENGTH} characters.` };
  if (password.length < MIN_PASSWORD_LENGTH)
    return {
      score: 0,
      label: `${MIN_PASSWORD_LENGTH - password.length} more character${MIN_PASSWORD_LENGTH - password.length === 1 ? "" : "s"} needed.`,
    };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (password.length >= 14 || (password.length >= 10 && classes >= 3)) return { score: 3, label: "Strong." };
  if (password.length >= 10 || classes >= 3) return { score: 2, label: "Good." };
  return { score: 1, label: "Okay. Longer, or mixing in numbers and symbols, is stronger." };
}

export type SignUpInput = { name: string; email: string; password: string; confirm: string };

/** Client-side checks before calling Supabase. Returns an error message or null. */
export function validateSignUp({ email, password, confirm }: SignUpInput): string | null {
  const e = email.trim();
  if (!e) return "Enter your email address.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return "That email address doesn't look right.";
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== confirm) return "The passwords don't match.";
  return null;
}

export type SignUpOutcome =
  /** "Confirm email" is off: we have a session, go to `next`. */
  | { kind: "signed-in" }
  /** "Confirm email" is on: no session yet, show "check your email". */
  | { kind: "confirm-email"; email: string }
  | { kind: "error"; message: string };

type SignUpData = {
  session?: unknown | null;
  user?: { identities?: unknown[] | null } | null;
} | null;

/**
 * Decide what the sign-up form shows after `supabase.auth.signUp`.
 *
 * With "Confirm email" ON and an email that is already registered, Supabase does not
 * return an error (that would reveal which emails have accounts); it returns a user
 * with no identities and no session, and sends no email. We still show "check your
 * email" for that case, so the page reveals nothing either.
 */
export function signUpOutcome(data: SignUpData, error: AuthErrorLike, email: string): SignUpOutcome {
  if (error) return { kind: "error", message: friendlySignUpError(error) };
  if (data?.session) return { kind: "signed-in" };
  return { kind: "confirm-email", email: email.trim() };
}

/** Where the confirmation email link lands: /auth/callback, then `next`. */
export function signUpRedirectUrl(origin: string, next: string): string {
  return `${origin.replace(/\/$/, "")}/auth/callback?next=${encodeURIComponent(next)}`;
}

/** The minimal client surface `performSignUp` needs (lets tests pass a fake). */
export type SignUpClient = {
  auth: {
    signUp: (args: {
      email: string;
      password: string;
      options?: { emailRedirectTo?: string; data?: Record<string, unknown> };
    }) => Promise<{ data: SignUpData; error: AuthErrorLike }>;
  };
};

export async function performSignUp(
  client: SignUpClient,
  input: SignUpInput,
  { origin, next }: { origin: string; next: string },
): Promise<SignUpOutcome> {
  const invalid = validateSignUp(input);
  if (invalid) return { kind: "error", message: invalid };
  const email = input.email.trim();
  const name = input.name.trim();
  try {
    const { data, error } = await client.auth.signUp({
      email,
      password: input.password,
      options: {
        emailRedirectTo: signUpRedirectUrl(origin, next),
        data: name ? { full_name: name } : undefined,
      },
    });
    return signUpOutcome(data, error, email);
  } catch (err) {
    return { kind: "error", message: friendlySignUpError({ message: (err as Error)?.message }) };
  }
}
