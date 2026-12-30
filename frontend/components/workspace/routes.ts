import {
  BarChart3,
  Library,
  MessageSquare,
  Network,
  Settings,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";

/** `/app/c/<id>` -> id. Reads the pathname rather than route params on purpose: after
 * the URL handoff (history.replaceState) the /app page tree stays mounted while the
 * URL says /app/c/<id>, and only usePathname reflects that. */
export function conversationIdFromPath(pathname: string | null): string | null {
  const m = pathname?.match(/^\/app\/c\/([^/?#]+)\/?$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function isChatPath(pathname: string | null): boolean {
  return pathname === "/app" || pathname === "/app/" || conversationIdFromPath(pathname) !== null;
}

export function conversationHref(id: string): string {
  return `/app/c/${encodeURIComponent(id)}`;
}

export function libraryHref(libraryId: string): string {
  return `/app/library/${encodeURIComponent(libraryId)}`;
}

export function documentHref(libraryId: string, documentId: string): string {
  return `${libraryHref(libraryId)}/doc/${encodeURIComponent(documentId)}`;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** `/app/library/<libraryId>` and below -> libraryId. */
export function libraryIdFromPath(pathname: string | null): string | null {
  const m = pathname?.match(/^\/app\/library\/([^/?#]+)/);
  return m ? decode(m[1]) : null;
}

/** `/app/library/<libraryId>/doc/<documentId>` -> documentId. */
export function documentIdFromPath(pathname: string | null): string | null {
  const m = pathname?.match(/^\/app\/library\/[^/?#]+\/doc\/([^/?#]+)\/?$/);
  return m ? decode(m[1]) : null;
}

export interface NavItem {
  key: "chat" | "library" | "explore" | "insights" | "admin" | "settings";
  label: string;
  href: string;
  icon: LucideIcon;
  /** Hidden from members (the page itself also answers 403). */
  adminOnly?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { key: "chat", label: "Chat", href: "/app", icon: MessageSquare },
  { key: "library", label: "Libraries", href: "/app/library", icon: Library },
  { key: "explore", label: "Explore", href: "/app/explore", icon: Network },
  { key: "insights", label: "Insights", href: "/app/insights", icon: BarChart3 },
  { key: "admin", label: "Admin", href: "/app/admin", icon: ShieldCheck, adminOnly: true },
  { key: "settings", label: "Settings", href: "/app/settings", icon: Settings },
];

export function isNavActive(item: NavItem, pathname: string | null): boolean {
  if (item.key === "chat") return isChatPath(pathname);
  return pathname === item.href || (pathname?.startsWith(`${item.href}/`) ?? false);
}

/** True when the key event comes from a text field (so global shortcuts stay out of the way). */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color"].includes(type);
  }
  return false;
}

export const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
