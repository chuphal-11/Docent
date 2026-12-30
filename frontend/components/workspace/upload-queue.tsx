"use client";

import { CheckCircle2, ChevronDown, CopyCheck, Loader2, X, XCircle } from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/upload";
import { cn } from "@/lib/utils";

import { FileTypeIcon } from "./file-type-icon";
import { IconButton } from "./icon-button";
import { documentHref } from "./routes";
import { useWorkspace, type UploadItem } from "./workspace-provider";

/**
 * Floating upload queue. It doesn't block anything: chatting continues while files
 * upload and index. Bottom-left on desktop (clear of the composer and toasts), under
 * the top bar on phones.
 */
export function UploadQueue() {
  const { uploads, uploading, clearFinishedUploads, cancelUploads, dismissUpload, documents } =
    useWorkspace();
  const [minimized, setMinimized] = useState(false);
  if (uploads.length === 0) return null;

  const pending = uploads.filter((u) => ["queued", "uploading", "processing"].includes(u.status)).length;
  const added = uploads.filter((u) => u.status === "ready").length;
  const failed = uploads.filter((u) => u.status === "error").length;
  const sending = uploads.some((u) => u.status === "queued" || u.status === "uploading");
  const title = uploading
    ? sending
      ? `Uploading ${pending} ${pending === 1 ? "file" : "files"}`
      : `Processing ${pending} ${pending === 1 ? "file" : "files"}`
    : failed > 0
      ? `${added} added · ${failed} failed`
      : "Uploads complete";
  const listId = "upload-queue-list";

  return (
    <section
      aria-label="Uploads"
      className="fixed inset-x-3 top-[3.75rem] z-40 overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-2 md:inset-x-auto md:bottom-4 md:left-4 md:top-auto md:w-[340px]"
    >
      <header className="flex items-center gap-1 border-b py-1.5 pl-3.5 pr-1.5">
        {uploading && <Loader2 className="mr-1 size-4 animate-spin text-primary" aria-hidden />}
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{title}</p>
        {sending && (
          <Button variant="ghost" size="sm" className="h-8 px-2 text-xs coarse:h-11" onClick={cancelUploads}>
            Cancel
          </Button>
        )}
        <IconButton
          label={minimized ? "Show uploads" : "Minimize uploads"}
          side="top"
          className="size-8"
          aria-expanded={!minimized}
          aria-controls={listId}
          onClick={() => setMinimized((m) => !m)}
        >
          <ChevronDown
            className={cn("transition-transform duration-200", minimized && "rotate-180")}
            aria-hidden
          />
        </IconButton>
        {!uploading && (
          <IconButton label="Dismiss uploads" side="top" className="size-8" onClick={clearFinishedUploads}>
            <X aria-hidden />
          </IconButton>
        )}
      </header>
      {!minimized && (
        <ul id={listId} className="max-h-[min(50vh,320px)] space-y-0.5 overflow-y-auto p-1.5">
          {uploads.map((item) => (
            <UploadRow
              key={item.id}
              item={item}
              existingName={
                item.status === "duplicate" && item.documentId
                  ? documents.find((d) => d.document_id === item.documentId)?.title
                  : undefined
              }
              onDismiss={() => dismissUpload(item.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function UploadRow({
  item,
  existingName,
  onDismiss,
}: {
  item: UploadItem;
  existingName?: string;
  onDismiss: () => void;
}) {
  const { hrefForDocument } = useWorkspace();
  const done = item.status === "ready" || item.status === "duplicate" || item.status === "error";
  const href = item.documentId
    ? (hrefForDocument(item.documentId) ??
      (item.libraryId ? documentHref(item.libraryId, item.documentId) : null))
    : null;
  const version = item.versionNo ? `v${item.versionNo}` : item.kind === "version" ? "New version" : "";
  let status: ReactNode;
  switch (item.status) {
    case "queued":
      status = <span className="text-muted-foreground">Waiting · {formatBytes(item.size)}</span>;
      break;
    case "uploading":
      status = <span className="text-muted-foreground">Uploading · {Math.round(item.progress * 100)}%</span>;
      break;
    case "processing":
      status = (
        <span className="text-muted-foreground">
          {version ? `${version} · ` : ""}
          {item.serverStatus === "processing" ? "Reading and indexing…" : "Stored · waiting to be processed"}
        </span>
      );
      break;
    case "ready":
      status = (
        <span className="text-success">
          {version ? `${version} ready` : "Ready"}
          {typeof item.chunks === "number" ? ` · ${item.chunks} passages` : ""}
        </span>
      );
      break;
    case "duplicate":
      status = (
        <span className="text-muted-foreground">
          {item.kind === "version"
            ? "Identical to the current version"
            : `Already in the library${existingName && existingName !== item.name ? ` as “${existingName}”` : ""}`}
        </span>
      );
      break;
    case "error":
      status = <span className="text-destructive">{item.message || "Couldn't add this file."}</span>;
      break;
  }

  const Icon =
    item.status === "ready"
      ? CheckCircle2
      : item.status === "duplicate"
        ? CopyCheck
        : item.status === "error"
          ? XCircle
          : null;

  return (
    <li className="group flex items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-foreground/[0.03]">
      <FileTypeIcon name={item.name} size="md" />
      <div className="min-w-0 flex-1">
        {href && done && item.status !== "error" ? (
          <Link
            href={href}
            className="block truncate text-[13px] font-medium hover:text-primary hover:underline"
            title={item.name}
          >
            {item.name}
          </Link>
        ) : (
          <p className="truncate text-[13px] font-medium" title={item.name}>
            {item.name}
          </p>
        )}
        <p className="mt-0.5 text-xs leading-snug">{status}</p>
        {(item.status === "uploading" || item.status === "processing") && (
          <div
            className="mt-1.5 h-1 overflow-hidden rounded-full bg-primary/15"
            role="progressbar"
            aria-label={`${item.name} upload progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={item.status === "uploading" ? Math.round(item.progress * 100) : undefined}
          >
            {item.status === "uploading" ? (
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200"
                style={{ width: `${Math.max(2, item.progress * 100)}%` }}
              />
            ) : (
              <div className="h-full w-2/5 animate-indeterminate rounded-full bg-primary" />
            )}
          </div>
        )}
      </div>
      {Icon && (
        <Icon
          className={cn(
            "mt-0.5 size-4 shrink-0",
            item.status === "ready" && "text-success",
            item.status === "duplicate" && "text-muted-foreground",
            item.status === "error" && "text-destructive",
          )}
          aria-hidden
        />
      )}
      {done && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={`Dismiss ${item.name}`}
          className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-foreground/10 focus-visible:opacity-100 group-hover:opacity-100 coarse:size-9 coarse:opacity-100"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}
