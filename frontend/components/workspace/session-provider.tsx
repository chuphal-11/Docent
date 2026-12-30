"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { ApiError, getMe, setAuthBridge } from "@/lib/api";
import { loginHref } from "@/lib/auth";
import { isAdminRole } from "@/lib/roles";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AUTH_ENABLED } from "@/lib/supabase/config";
import type { Role } from "@/lib/types";

/**
 * Who is signed in, and their role. In Supabase mode the session comes from the
 * Supabase client (cookies), every API call gets `Authorization: Bearer <token>`
 * through the bridge installed here, and the role comes from `GET /me`. In dev mode
 * there is no session: `/me` reports the backend's dev user.
 */

export type SessionStatus = "loading" | "ready" | "error";

export interface SessionUser {
  id: string;
  email: string;
}

interface SessionValue {
  status: SessionStatus;
  user: SessionUser | null;
  role: Role | null;
  isAdmin: boolean;
  /** True when NEXT_PUBLIC_SUPABASE_URL is unset (no sign-in). */
  devMode: boolean;
  authMode: string | null;
  error: string | null;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}

function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** Installs the API auth bridge before children mount, so their first requests carry the token. */
function installBridge() {
  const supabase = getSupabaseBrowserClient();
  if (!supabase) {
    setAuthBridge(null);
    return;
  }
  setAuthBridge({
    async getAccessToken() {
      // getSession refreshes the access token first when it is about to expire.
      const { data } = await supabase.auth.getSession();
      return data.session?.access_token ?? null;
    },
    async refreshSession() {
      const { data, error } = await supabase.auth.refreshSession();
      if (error) return null;
      return data.session?.access_token ?? null;
    },
    onUnauthorized() {
      const next = currentPath();
      void supabase.auth.signOut({ scope: "local" }).finally(() => {
        window.location.assign(loginHref(next));
      });
    },
  });
}

let bridgeInstalled = false;

export function SessionProvider({ children }: { children: ReactNode }) {
  if (!bridgeInstalled && typeof window !== "undefined") {
    bridgeInstalled = true;
    installBridge();
  }

  const [status, setStatus] = useState<SessionStatus>("loading");
  const [user, setUser] = useState<SessionUser | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [authMode, setAuthMode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const me = await getMe(controller.signal);
      if (controller.signal.aborted) return;
      setUser({ id: me.user_id, email: me.email });
      setRole(me.role);
      setAuthMode(me.auth_mode);
      setError(null);
      setStatus("ready");
    } catch (e) {
      if (controller.signal.aborted) return;
      // Keep any session email we already know; the role stays unknown (member UI).
      const supabase = getSupabaseBrowserClient();
      if (supabase) {
        const { data } = await supabase.auth.getSession();
        const u = data.session?.user;
        if (u) setUser((prev) => prev ?? { id: u.id, email: u.email ?? "" });
      }
      setError(e instanceof ApiError ? e.message : "Couldn't load your account.");
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => request.current?.abort();
  }, [reload]);

  // Signed out in another tab (or the session was revoked): go to the login page.
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") window.location.assign(loginHref(currentPath()));
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const signOut = useCallback(async () => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    await supabase.auth.signOut();
    window.location.assign("/login");
  }, []);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      user,
      role,
      isAdmin: isAdminRole(role),
      devMode: !AUTH_ENABLED,
      authMode,
      error,
      reload,
      signOut,
    }),
    [status, user, role, authMode, error, reload, signOut],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
