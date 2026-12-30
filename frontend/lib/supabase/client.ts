"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

import { AUTH_ENABLED, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./config";

let client: SupabaseClient | null = null;

/**
 * The browser Supabase client (one per tab). The session lives in cookies so the
 * middleware and route handlers see it too. Null in dev mode.
 */
export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!AUTH_ENABLED || typeof window === "undefined") return null;
  if (!client) client = createBrowserClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
  return client;
}
