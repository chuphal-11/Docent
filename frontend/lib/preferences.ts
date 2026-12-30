/**
 * Preferences kept on this device only (labelled as such in Settings).
 * The sidebar state is a cookie so the server renders the right width on first paint.
 */

export const PREFS_KEY = "docent:prefs:v1";
export const SIDEBAR_COOKIE = "docent_sidebar";

export const MIN_K = 1;
export const MAX_K = 20;

export interface Preferences {
  /** Retrieval depth sent with /chat; null lets the server decide. */
  k: number | null;
}

export const DEFAULT_PREFERENCES: Preferences = { k: null };

export function clampK(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(MAX_K, Math.max(MIN_K, Math.round(value)));
}

export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return DEFAULT_PREFERENCES;
  try {
    const data = JSON.parse(raw) as Partial<Preferences> | null;
    return { k: clampK(data?.k ?? null) };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function loadPreferences(): Preferences {
  try {
    return parsePreferences(window.localStorage.getItem(PREFS_KEY));
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(prefs: Preferences): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage unavailable: the preference lasts for this visit only */
  }
}

export function writeSidebarCookie(collapsed: boolean): void {
  try {
    document.cookie = `${SIDEBAR_COOKIE}=${collapsed ? "collapsed" : "expanded"}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
  } catch {
    /* ignore */
  }
}
