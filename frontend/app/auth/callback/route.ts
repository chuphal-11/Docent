import { NextResponse, type NextRequest } from "next/server";

import { DEFAULT_AFTER_LOGIN, asOtpType, callbackTarget, linkErrorMessage, safeNext } from "@/lib/auth";
import { AUTH_ENABLED } from "@/lib/supabase/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const EXPIRED = "That link has expired or was already used. Sign in, or ask for a new one.";
const OTHER_BROWSER =
  "Your email is confirmed, but the link was opened in a different browser. Sign in with your email and password to continue.";

/**
 * Where Supabase email links land (sign-up confirmations, invites, password recovery):
 * - `?code=…` (PKCE: sign-up and "Forgot password" started in this browser): exchange it.
 * - `?token_hash=…&type=signup|email|invite|recovery|…` (custom email templates): verify it.
 * - Neither: the link used the implicit flow (admin-generated invite links put the
 *   tokens in the URL #fragment, which never reaches the server). Redirect to
 *   /auth/confirm; browsers keep the fragment across the redirect, and that page
 *   reads it in the browser.
 * `next` is honoured (same-site paths only).
 */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const rawNext = url.searchParams.get("next");
  const next = safeNext(rawNext, DEFAULT_AFTER_LOGIN);
  const toLogin = (message: string) => {
    const login = new URL("/login", request.url);
    login.searchParams.set("error", message);
    if (next !== DEFAULT_AFTER_LOGIN) login.searchParams.set("next", next);
    return NextResponse.redirect(login);
  };

  if (!AUTH_ENABLED) return NextResponse.redirect(new URL(next, request.url));

  const errorDescription = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (errorDescription)
    return toLogin(linkErrorMessage(url.searchParams.get("error_code"), errorDescription));

  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = asOtpType(url.searchParams.get("type"));

  if (code) {
    const supabase = createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      // A PKCE link opened in another browser has no code verifier here. For sign-up
      // links Supabase has already confirmed the email by this point.
      const m = `${error.code ?? ""} ${error.message ?? ""}`.toLowerCase();
      return toLogin(m.includes("code verifier") || m.includes("code_verifier") ? OTHER_BROWSER : EXPIRED);
    }
    return NextResponse.redirect(new URL(callbackTarget(type, rawNext), request.url));
  }

  if (tokenHash && type) {
    const supabase = createSupabaseServerClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (error) return toLogin(EXPIRED);
    return NextResponse.redirect(new URL(callbackTarget(type, rawNext), request.url));
  }

  const confirm = new URL("/auth/confirm", request.url);
  confirm.searchParams.set("next", next);
  return NextResponse.redirect(confirm);
}
