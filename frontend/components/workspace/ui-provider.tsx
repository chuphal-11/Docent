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

import {
  DEFAULT_PREFERENCES,
  clampK,
  loadPreferences,
  savePreferences,
  writeSidebarCookie,
  type Preferences,
} from "@/lib/preferences";

/**
 * Workspace UI state that must outlive route changes: sidebar, mobile nav, the
 * Sources panel, the command palette, local preferences, the composer handle and
 * the polite live region.
 */

export interface SourcesTarget {
  conversationId: string;
  messageId: string;
  /** Citation number to scroll to and highlight. */
  focus: number | null;
  /** Bumped on every open so the panel re-scrolls even to the same number. */
  nonce: number;
}

interface UIContextValue {
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;

  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;

  sources: SourcesTarget | null;
  sourcesOpen: boolean;
  openSources: (conversationId: string, messageId: string, focus?: number | null) => void;
  closeSources: () => void;

  paletteOpen: boolean;
  setPaletteOpen: (open: boolean | ((open: boolean) => boolean)) => void;

  prefs: Preferences;
  prefsLoaded: boolean;
  setK: (k: number | null) => void;

  /** Polite screen-reader announcement ("Answer ready", upload results, errors). */
  announce: (message: string) => void;

  registerComposer: (el: HTMLTextAreaElement | null) => void;
  focusComposer: () => boolean;
}

const UIContext = createContext<UIContextValue | null>(null);

export function useUI(): UIContextValue {
  const ctx = useContext(UIContext);
  if (!ctx) throw new Error("useUI must be used inside <UIProvider>");
  return ctx;
}

export function UIProvider({
  children,
  initialSidebarCollapsed = false,
}: {
  children: ReactNode;
  initialSidebarCollapsed?: boolean;
}) {
  const [sidebarCollapsed, setCollapsedState] = useState(initialSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sources, setSources] = useState<SourcesTarget | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const liveTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    setPrefs(loadPreferences());
    setPrefsLoaded(true);
  }, []);

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setCollapsedState(collapsed);
    writeSidebarCookie(collapsed);
  }, []);

  const toggleSidebar = useCallback(() => {
    setCollapsedState((prev) => {
      writeSidebarCookie(!prev);
      return !prev;
    });
  }, []);

  const openSources = useCallback(
    (conversationId: string, messageId: string, focus: number | null = null) => {
      setSources((prev) => ({ conversationId, messageId, focus, nonce: (prev?.nonce ?? 0) + 1 }));
      setSourcesOpen(true);
    },
    [],
  );

  const closeSources = useCallback(() => setSourcesOpen(false), []);

  const setK = useCallback((k: number | null) => {
    const next = { k: k === null ? null : clampK(k) };
    setPrefs(next);
    savePreferences(next);
  }, []);

  const announce = useCallback((message: string) => {
    // Clear first so repeating the same message is still announced.
    setLiveMessage("");
    clearTimeout(liveTimer.current);
    liveTimer.current = setTimeout(() => setLiveMessage(message), 60);
  }, []);

  useEffect(() => () => clearTimeout(liveTimer.current), []);

  const registerComposer = useCallback((el: HTMLTextAreaElement | null) => {
    composerRef.current = el;
  }, []);

  const focusComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el || el.disabled) return false;
    el.focus();
    return true;
  }, []);

  const value = useMemo<UIContextValue>(
    () => ({
      sidebarCollapsed,
      setSidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      setMobileNavOpen,
      sources,
      sourcesOpen,
      openSources,
      closeSources,
      paletteOpen,
      setPaletteOpen,
      prefs,
      prefsLoaded,
      setK,
      announce,
      registerComposer,
      focusComposer,
    }),
    [
      sidebarCollapsed,
      setSidebarCollapsed,
      toggleSidebar,
      mobileNavOpen,
      sources,
      sourcesOpen,
      openSources,
      closeSources,
      paletteOpen,
      prefs,
      prefsLoaded,
      setK,
      announce,
      registerComposer,
      focusComposer,
    ],
  );

  return (
    <UIContext.Provider value={value}>
      {children}
      <div aria-live="polite" aria-atomic="true" role="status" className="sr-only">
        {liveMessage}
      </div>
    </UIContext.Provider>
  );
}
