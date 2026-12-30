/**
 * Small, framework-free auth helpers shared by the middleware, the auth routes and
 * the client (and unit-tested).
 */

export const DEFAULT_AFTER_LOGIN = "/app";
export const SET_PASSWORD_PATH = "/auth/set-password";
export const LOGIN_PATH = "/login";
export const SIGNUP_PATH = "/signup";

/**
 * Only same-site relative paths are allowed as `next` (no `//host`, no `\`, no scheme),
 * so a crafted link can't bounce a signed-in user to another site.
 */
export function safeNext(next: string | null | undefined, fallback = DEFAULT_AFTER_LOGIN): string {
  if (!next) return fallback;
  let value = next.trim();
  try {
    value = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  if (/[\u0000-\u001f]/.test(value)) return fallback;
  // Never send people back to the sign-in / sign-up pages themselves.
  if (isAuthPagePath(value.split(/[?#]/)[0]) || value.startsWith("/auth/callback")) return fallback;
  return value;
}

/** Paths the middleware protects: the workspace and the set-password page. */
export function isProtectedPath(pathname: string): boolean {
  return (
    pathname === "/app" ||
    pathname.startsWith("/app/") ||
    pathname === SET_PASSWORD_PATH ||
    pathname.startsWith("/share/")
  );
}

/** Public auth pages that signed-in visitors are sent away from (to `next`). */
export function isAuthPagePath(pathname: string): boolean {
  return pathname === LOGIN_PATH || pathname === SIGNUP_PATH;
}

export function loginHref(next?: string | null): string {
  const target = safeNext(next, "");
  return target ? `${LOGIN_PATH}?next=${encodeURIComponent(target)}` : LOGIN_PATH;
}

export function signupHref(next?: string | null): string {
  const target = safeNext(next, "");
  return target ? `${SIGNUP_PATH}?next=${encodeURIComponent(target)}` : SIGNUP_PATH;
}

/** Parse `#access_token=…&refresh_token=…` (implicit-flow links such as admin invites). */
export function parseHashParams(hash: string): Record<string, string> {
  const out: Record<string, string> = {};
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  params.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

export const EMAIL_OTP_TYPES = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
] as const;
export type EmailOtpType = (typeof EMAIL_OTP_TYPES)[number];

export function asOtpType(value: string | null): EmailOtpType | null {
  return value && (EMAIL_OTP_TYPES as readonly string[]).includes(value) ? (value as EmailOtpType) : null;
}

export const MIN_PASSWORD_LENGTH = 8;

/** Returns an error message, or null when the password is acceptable. */
export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password !== confirm) return "The passwords don't match.";
  return null;
}

/**
 * Where /auth/callback sends someone after a verified email link: invites and password
 * recovery go to the set-password page (unless `next` says otherwise); sign-up
 * confirmations, magic links and email changes go to `next` (default /app).
 */
export function callbackTarget(type: EmailOtpType | null, next: string | null | undefined): string {
  if (type === "invite" || type === "recovery") return safeNext(next, SET_PASSWORD_PATH);
  return safeNext(next, DEFAULT_AFTER_LOGIN);
}

/** Friendly text for an error that Supabase put on an email-link redirect. */
export function linkErrorMessage(errorCode: string | null, description: string | null): string {
  if (errorCode === "otp_expired")
    return "That link has expired or was already used. Sign in, or ask for a new link.";
  return (description || "That link didn't work. Please try again.").replace(/\+/g, " ");
}
