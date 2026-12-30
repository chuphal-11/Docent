import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { DEFAULT_AFTER_LOGIN, isAuthPagePath, isProtectedPath, safeNext } from "@/lib/auth";
import { AUTH_ENABLED, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/config";

/**
 * Refreshes the Supabase session cookies on every page request (the standard
 * @supabase/ssr pattern) and gates the workspace:
 * - /app/* and /auth/set-password need a session, otherwise -> /login?next=…
 * - /login or /signup with a session -> `next` (or /app)
 * In dev mode (no NEXT_PUBLIC_SUPABASE_URL) it does nothing.
 */
export async function middleware(request: NextRequest) {
  if (!AUTH_ENABLED) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // Do not run code between createServerClient and getClaims: getClaims refreshes an
  // expired session and verifies the JWT (locally, via the project's JWKS).
  let signedIn = false;
  try {
    const { data } = await supabase.auth.getClaims();
    signedIn = Boolean(data?.claims?.sub);
  } catch {
    signedIn = false;
  }

  const { pathname, search } = request.nextUrl;

  const redirectTo = (url: URL) => {
    const redirect = NextResponse.redirect(url);
    // Keep any refreshed session cookies on the redirect.
    response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
    return redirect;
  };

  if (!signedIn && isProtectedPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", `${pathname}${search}`);
    return redirectTo(url);
  }

  if (signedIn && isAuthPagePath(pathname)) {
    const target = safeNext(request.nextUrl.searchParams.get("next"), DEFAULT_AFTER_LOGIN);
    return redirectTo(new URL(target, request.url));
  }

  return response;
}

export const config = {
  // Pages only: skip Next internals, the API proxy, the auth callback (it sets its own
  // cookies) and static files.
  matcher: [
    "/((?!_next/static|_next/image|api/|auth/callback|favicon.ico|icon.svg|manifest.webmanifest|robots.txt|sitemap.xml|opengraph-image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
