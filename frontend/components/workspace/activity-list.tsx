"use client";

import Link from "next/link";

import { Skeleton } from "@/components/ui/skeleton";
import type { AuditItem } from "@/lib/types";
import { cn } from "@/lib/utils";

import { FileTypeIcon } from "./file-type-icon";
import { RelativeDate } from "./relative-date";

/** Audit items (`GET /admin/audit`, `GET /libraries/{id}/activity`), newest first. */

export const ACTION_LABEL: Record<string, string> = {
  "document.create": "Added a document",
  "version.upload": "Uploaded a version",
  "version.ready": "Version ready",
  "version.failed": "Version failed",
  "version.set_current": "Changed the current version",
  "version.delete": "Deleted a version",
  "document.archive": "Archived",
  "document.restore": "Restored",
  "document.rename": "Renamed",
  "document.delete": "Deleted a document",
  "user.create": "Added a user",
  "user.invite": "Invited a user",
  "user.role": "Changed a role",
  "user.delete": "Deleted a user",
  "library.create": "Created a library",
  "library.rename": "Renamed a library",
  "library.delete": "Deleted a library",
  "library.member_add": "Added a member",
  "library.member_role": "Changed a member's access",
  "library.member_remove": "Removed a member",
  "share.create": "Shared a chat",
  "share.revoke": "Stopped sharing a chat",
};

export function actionLabel(action: string): string {
  return ACTION_LABEL[action] ?? action.replace(/[._]/g, " ");
}

export function detailText(details: unknown): string {
  if (!details || typeof details !== "object") return typeof details === "string" ? details : "";
  const d = details as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of [
    "name",
    "email",
    "role",
    "from",
    "to",
    "title",
    "old_title",
    "new_title",
    "filename",
    "error",
  ]) {
    const v = d[key];
    if (typeof v === "string" || typeof v === "number") parts.push(`${key.replace(/_/g, " ")}: ${v}`);
  }
  return parts.join(" · ");
}

function dotClass(action: string): string {
  if (action.endsWith(".failed") || action.endsWith(".delete")) return "bg-destructive";
  if (action.startsWith("user.") || action.startsWith("library.member")) return "bg-brass";
  if (action.startsWith("share.")) return "bg-success";
  return "bg-primary";
}

export function ActivitySkeleton() {
  return (
    <div className="space-y-2" aria-busy>
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-12 w-full rounded-lg" />
      ))}
    </div>
  );
}

export function ActivityList({
  items,
  hrefForDocument,
  empty = "No activity yet.",
}: {
  items: AuditItem[];
  /** Link for a document id, or null when the viewer can't open it. */
  hrefForDocument: (documentId: string) => string | null;
  empty?: string;
}) {
  if (items.length === 0) {
    return (
      <p className="rounded-xl border border-dashed px-6 py-12 text-center text-sm text-muted-foreground">
        {empty}
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <ol aria-label="Recent activity, newest first">
        {items.map((a, i) => {
          const text = detailText(a.details);
          const href = a.document_id ? hrefForDocument(a.document_id) : null;
          return (
            <li key={`${a.created_at}-${i}`} className="flex gap-3 border-t px-4 py-3 first:border-t-0">
              <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", dotClass(a.action))} aria-hidden />
              <div className="min-w-0 flex-1 text-sm">
                <p>
                  <span className="font-medium">{a.actor_email ?? "System"}</span>{" "}
                  <span className="text-muted-foreground">{actionLabel(a.action).toLowerCase()}</span>
                  {a.document_title && (
                    <>
                      {" "}
                      {href ? (
                        <Link
                          href={href}
                          className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                        >
                          <FileTypeIcon size="sm" name={a.document_title} />
                          {a.document_title}
                        </Link>
                      ) : (
                        <span className="font-medium">{a.document_title}</span>
                      )}
                    </>
                  )}
                  {typeof a.version_no === "number" && (
                    <span className="font-mono text-xs text-muted-foreground"> v{a.version_no}</span>
                  )}
                </p>
                {text && <p className="mt-0.5 truncate text-xs text-muted-foreground">{text}</p>}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                <RelativeDate iso={a.created_at} />
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
