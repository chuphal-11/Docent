"use client";

import { Menu, SquarePen, Upload } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { resolveConversationId } from "@/lib/conversations";
import type { Conversation } from "@/lib/types";
import { FORMATS_LABEL, MAX_FILE_MB } from "@/lib/upload";

import { ChatProvider, useChatActions, useChatState } from "./chat-provider";
import { CommandPalette } from "./command-palette";
import { IconButton } from "./icon-button";
import { ShareButton } from "./share-dialog";
import { NAV_ITEMS, conversationIdFromPath, isChatPath, isNavActive, isTypingTarget } from "./routes";
import { SessionProvider } from "./session-provider";
import { DesktopSidebar, SidebarContent } from "./sidebar";
import { SourcesPanel } from "./sources-panel";
import { UIProvider, useUI } from "./ui-provider";
import { UploadQueue } from "./upload-queue";
import { LG_QUERY, useMediaQuery } from "./use-media-query";
import { WorkspaceProvider, useWorkspace } from "./workspace-provider";

/**
 * The /app shell. Providers sit here, in the layout, so they persist across every
 * /app/* navigation: chat streams, the upload queue and health polling never restart
 * when the route changes.
 */
export function WorkspaceShell({
  children,
  initialSidebarCollapsed,
}: {
  children: ReactNode;
  initialSidebarCollapsed: boolean;
}) {
  return (
    <SessionProvider>
      <UIProvider initialSidebarCollapsed={initialSidebarCollapsed}>
        <WorkspaceProvider>
          <ChatProvider>
            <ShellLayout>{children}</ShellLayout>
          </ChatProvider>
        </WorkspaceProvider>
      </UIProvider>
    </SessionProvider>
  );
}

/** Is a Radix dialog / menu layer open? (Then it owns Escape and "/".) */
function layerOpen(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"]',
    ),
  );
}

function ShellLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { uploadFiles, canUpload } = useWorkspace();
  const { setPaletteOpen, focusComposer, sourcesOpen, closeSources, mobileNavOpen, setMobileNavOpen } =
    useUI();
  const isLg = useMediaQuery(LG_QUERY, true);

  // Whole-window drop target. Validation happens in uploadFiles (clear per-file
  // reasons), so the dropzone itself accepts everything.
  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (accepted, rejected) => uploadFiles([...accepted, ...rejected.map((r) => r.file)]),
    noClick: true,
    noKeyboard: true,
    multiple: true,
    // Only when the user can edit some library (the open one, else their own).
    disabled: !canUpload,
  });

  // Global shortcuts: Cmd/Ctrl+K palette, "/" focuses the composer, Esc closes the Sources panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (e.defaultPrevented) return;
      if (
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isTypingTarget(e.target) &&
        !layerOpen()
      ) {
        if (focusComposer()) e.preventDefault();
        return;
      }
      if (e.key === "Escape" && sourcesOpen && isLg && !layerOpen()) closeSources();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPaletteOpen, focusComposer, sourcesOpen, closeSources, isLg]);

  // Close the mobile drawer after any navigation.
  useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname, setMobileNavOpen]);

  return (
    <div {...getRootProps({ className: "flex h-dvh overflow-hidden bg-background outline-none" })}>
      <DesktopSidebar />

      <div className="flex min-w-0 flex-1 flex-col">
        <MobileTopBar />
        <MainArea isLg={isLg} onChatRoute={isChatPath(pathname)}>
          {children}
        </MainArea>
      </div>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent side="left" id="mobile-nav" className="w-[288px] max-w-[85vw] bg-sidebar p-0">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">
            Workspace sections, recent conversations and status.
          </SheetDescription>
          <SidebarContent variant="sheet" onNavigate={() => setMobileNavOpen(false)} />
        </SheetContent>
      </Sheet>

      <UploadQueue />
      <CommandPalette />
      {isDragActive && <DropOverlay />}
    </div>
  );
}

function MobileTopBar() {
  const pathname = usePathname();
  const { mobileNavOpen, setMobileNavOpen } = useUI();
  const { conversations, draftId, aliases } = useChatState();
  const { newChat } = useChatActions();

  let title = "Docent";
  let conversation: Conversation | undefined;
  if (isChatPath(pathname)) {
    const id = resolveConversationId({ aliases }, conversationIdFromPath(pathname) ?? draftId);
    conversation = conversations.find((c) => c.id === id);
    title = conversation?.title ?? "New chat";
  } else {
    title = NAV_ITEMS.find((item) => isNavActive(item, pathname))?.label ?? "Docent";
  }

  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b bg-background px-1.5 md:hidden">
      <IconButton
        label="Open menu"
        side="bottom"
        onClick={() => setMobileNavOpen(true)}
        aria-expanded={mobileNavOpen}
        aria-controls="mobile-nav"
        className="size-11"
      >
        <Menu aria-hidden />
      </IconButton>
      <p className="min-w-0 flex-1 truncate text-center text-sm font-medium">{title}</p>
      {conversation && <ShareButton conversation={conversation} className="size-11" />}
      <IconButton label="New chat" side="bottom" onClick={newChat} className="size-11">
        <SquarePen aria-hidden />
      </IconButton>
    </header>
  );
}

const SOURCES_DEFAULT_PX = 380;
const SOURCES_MIN_PX = 300;
const SOURCES_MAX_PX = 680;

/**
 * Chat column plus the resizable Sources panel (lg and up). react-resizable-panels
 * sizes in percentages, so the pixel targets are converted with the measured width.
 * Below lg the Sources panel is a bottom sheet.
 */
function MainArea({
  children,
  isLg,
  onChatRoute,
}: {
  children: ReactNode;
  isLg: boolean;
  onChatRoute: boolean;
}) {
  const { sourcesOpen, closeSources } = useUI();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const showPanel = isLg && onChatRoute && sourcesOpen && width > 0;
  const pct = (px: number) => Math.min(60, Math.max(10, (px / Math.max(width, 1)) * 100));

  return (
    <div ref={wrapRef} className="min-h-0 flex-1">
      <ResizablePanelGroup direction="horizontal">
        <ResizablePanel
          id="main"
          order={1}
          minSize={40}
          defaultSize={showPanel ? 100 - pct(SOURCES_DEFAULT_PX) : 100}
        >
          <main id="main" tabIndex={-1} className="h-full outline-none">
            {children}
          </main>
        </ResizablePanel>
        {showPanel && (
          <>
            <ResizableHandle withHandle aria-label="Resize sources panel" />
            <ResizablePanel
              id="sources"
              order={2}
              defaultSize={pct(SOURCES_DEFAULT_PX)}
              minSize={pct(SOURCES_MIN_PX)}
              maxSize={pct(SOURCES_MAX_PX)}
            >
              <SourcesPanel variant="panel" />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      <Sheet open={!isLg && onChatRoute && sourcesOpen} onOpenChange={(open) => !open && closeSources()}>
        <SheetContent side="bottom" className="h-[85dvh] overflow-hidden rounded-t-2xl p-0">
          <SourcesPanel variant="sheet" />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function DropOverlay() {
  const { uploadTarget } = useWorkspace();
  return (
    <div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm animate-in fade-in-0">
      <div className="flex w-full max-w-lg flex-col items-center rounded-3xl border-2 border-dashed border-primary/60 bg-card px-8 py-14 text-center shadow-lg">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Upload className="size-6" aria-hidden />
        </span>
        <p className="mt-5 font-serif text-2xl font-semibold tracking-tight">
          Drop to add to {uploadTarget ? `“${uploadTarget.name}”` : "your library"}
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          {FORMATS_LABEL} · up to {MAX_FILE_MB} MB each
        </p>
      </div>
    </div>
  );
}
