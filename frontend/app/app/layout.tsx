import type { Metadata } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { SIDEBAR_COOKIE } from "@/lib/preferences";

export const metadata: Metadata = {
  title: "Workspace",
  robots: { index: false, follow: false },
};

/**
 * Workspace layout. It stays mounted across /app, /app/c/[id], Library, Insights and
 * Settings, which is what keeps streaming answers and uploads alive while you move
 * around. The sidebar width comes from a cookie so the first paint is already right.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  const collapsed = cookies().get(SIDEBAR_COOKIE)?.value === "collapsed";
  return <WorkspaceShell initialSidebarCollapsed={collapsed}>{children}</WorkspaceShell>;
}
