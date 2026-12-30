"use client";

import { ArrowUpRight, CloudOff, FileWarning, Loader2, RefreshCw, Sparkles, Upload } from "lucide-react";

import { LogoMark } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { parseDate } from "@/lib/format";
import type { LibraryDocument } from "@/lib/types";
import { FORMATS_LABEL, MAX_FILE_MB, MAX_FILES_PER_BATCH } from "@/lib/upload";
import { cn } from "@/lib/utils";

import { FileTypeIcon } from "./file-type-icon";
import { useWorkspace } from "./workspace-provider";

/** Click-to-browse upload card. Dropping files anywhere in the workspace also works. */
export function DropZoneCard({ size = "lg", className }: { size?: "lg" | "md"; className?: string }) {
  const { openFilePicker, uploading } = useWorkspace();
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-input/60 bg-card/60 text-center",
        size === "lg" ? "px-6 py-12 sm:py-16" : "px-5 py-8",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          "flex items-center justify-center rounded-2xl bg-primary/10 text-primary",
          size === "lg" ? "size-14 [&_svg]:size-6" : "size-11 [&_svg]:size-5",
        )}
      >
        {uploading ? <Loader2 className="animate-spin" /> : <Upload />}
      </span>
      <p className={cn("mt-4 font-medium", size === "lg" ? "text-base" : "text-sm")}>
        Drop files anywhere, or browse
      </p>
      <p className="mt-1 max-w-sm text-sm text-muted-foreground">
        {FORMATS_LABEL} · up to {MAX_FILE_MB} MB each · {MAX_FILES_PER_BATCH} files per upload
      </p>
      <Button type="button" className="mt-5 h-10 coarse:h-11" onClick={openFilePicker}>
        <Upload aria-hidden />
        Upload documents
      </Button>
    </div>
  );
}

export function NoDocumentsState() {
  const { canUpload, documents } = useWorkspace();
  const processing = documents.some((d) => d.current_version === null && !d.archived);
  if (!canUpload) {
    return (
      <div className="mx-auto flex max-w-md flex-col items-center pt-[12vh] text-center">
        <LogoMark className="size-11" />
        <h1 className="mt-5 text-3xl font-semibold tracking-tight">Nothing to search yet</h1>
        <p className="mt-3 text-muted-foreground">
          {processing
            ? "Documents are being processed. You can ask questions as soon as the first one is ready."
            : "Docent answers from your libraries and the ones people share with you. Create a library or ask someone to share theirs."}
        </p>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-2xl pt-[8vh]">
      <div className="mb-8 text-center">
        <LogoMark className="mx-auto size-11" />
        <h1 className="mt-5 text-3xl font-semibold tracking-tight sm:text-4xl">Start with a document</h1>
        <p className="mx-auto mt-3 max-w-md text-muted-foreground">
          {processing
            ? "Your upload is being processed. You can ask questions as soon as the first version is ready."
            : "Add the files your team asks about. Docent indexes them on the server, then answers questions with citations to the exact passages."}
        </p>
      </div>
      <DropZoneCard />
    </div>
  );
}

export function DocumentsErrorState({ message, offline }: { message: string | null; offline: boolean }) {
  const { refreshDocuments, checkHealth } = useWorkspace();
  const Icon = offline ? CloudOff : FileWarning;
  return (
    <div className="mx-auto flex max-w-md flex-col items-center pt-[14vh] text-center">
      <span className="flex size-12 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
        <Icon className="size-5" aria-hidden />
      </span>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight">
        {offline ? "Docent's server is offline" : "Couldn't load your library"}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {offline
          ? "The workspace can't reach the API. Questions and your conversation history need the server."
          : message || "Something went wrong while loading your documents."}
      </p>
      <Button
        variant="outline"
        className="mt-6 h-10 bg-card coarse:h-11"
        onClick={() => {
          void checkHealth();
          void refreshDocuments();
        }}
      >
        <RefreshCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}

export function GreetingSkeleton() {
  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center pt-[12vh]" aria-hidden>
      <Skeleton className="size-11 rounded-xl" />
      <Skeleton className="mt-5 h-9 w-80 max-w-full" />
      <Skeleton className="mt-4 h-4 w-64" />
      <div className="mt-8 grid w-full gap-2.5 sm:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-16 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

/** "Quarterly-report_2024.pdf" -> "Quarterly report 2024". */
export function prettyDocName(source: string, max = 40): string {
  const base = source.split(/[\\/]/).pop() || source;
  const name = base
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const out = name || base;
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

export function buildSuggestions(
  documents: readonly Pick<LibraryDocument, "title" | "updated_at">[],
): string[] {
  const recent = [...documents].sort(
    (a, b) => (parseDate(b.updated_at)?.getTime() ?? 0) - (parseDate(a.updated_at)?.getTime() ?? 0),
  );
  const names = recent.map((d) => prettyDocName(d.title));
  const [a, b, c] = [names[0], names[1] ?? names[0], names[2] ?? names[1] ?? names[0]];
  if (!a) return [];
  const out = [
    `Summarize “${a}” in five bullet points`,
    `What are the key takeaways from “${b}”?`,
    names.length > 1 ? `How do “${a}” and “${b}” differ?` : `What questions does “${a}” answer?`,
    `List any dates, deadlines or numbers mentioned in “${c}”`,
  ];
  return Array.from(new Set(out)).slice(0, 4);
}

export function Greeting({ onAsk }: { onAsk: (question: string) => void }) {
  const { searchableDocuments: documents } = useWorkspace();
  const suggestions = buildSuggestions(documents);
  const shown = documents.slice(0, 3);
  const more = documents.length - shown.length;

  return (
    <div className="mx-auto flex max-w-2xl flex-col items-center pt-[10vh] text-center sm:pt-[14vh]">
      <LogoMark className="size-11" />
      <h1 className="mt-5 text-3xl font-semibold tracking-tight sm:text-4xl">What would you like to know?</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        {documents.length} {documents.length === 1 ? "document" : "documents"} indexed
      </p>
      <ul className="mt-3 flex max-w-full flex-wrap justify-center gap-1.5" aria-label="Indexed documents">
        {shown.map((d) => (
          <li
            key={d.document_id}
            className="flex min-w-0 max-w-[14rem] items-center gap-1.5 rounded-full border bg-card py-1 pl-1 pr-3 text-xs"
          >
            <FileTypeIcon type={d.file_type} name={d.title} size="sm" className="rounded-full" />
            <span className="truncate">{d.title}</span>
          </li>
        ))}
        {more > 0 && (
          <li className="flex items-center rounded-full border border-dashed px-3 py-1 text-xs text-muted-foreground">
            and {more} more
          </li>
        )}
      </ul>

      {suggestions.length > 0 && (
        <div className="mt-10 w-full">
          <p className="mb-3 flex items-center justify-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
            <Sparkles className="size-3.5" aria-hidden />
            Try asking
          </p>
          <ul className="grid w-full gap-2.5 sm:grid-cols-2">
            {suggestions.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => onAsk(s)}
                  className="group flex h-full min-h-14 w-full items-start gap-3 rounded-xl border bg-card p-3.5 text-left text-sm shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/40"
                >
                  <span className="min-w-0 flex-1 leading-snug">{s}</span>
                  <ArrowUpRight
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                    aria-hidden
                  />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
