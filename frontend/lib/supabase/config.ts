/**
 * Supabase settings. Both values are public by design (the publishable key only works
 * with the policies Supabase enforces; Docent's tables are not exposed to it).
 *
 * When NEXT_PUBLIC_SUPABASE_URL is unset the app runs in dev mode: no sign-in, no
 * Authorization header, and a "Dev mode" badge in the workspace.
 */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") || "";
export const SUPABASE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || "";

export const AUTH_ENABLED = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
