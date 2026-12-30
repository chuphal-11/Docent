import { FileCode2, FileText, FileType2, Hash, Presentation, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  pdf: FileText,
  docx: FileType2,
  doc: FileType2,
  pptx: Presentation,
  html: FileCode2,
  htm: FileCode2,
  md: Hash,
  markdown: Hash,
};

const LABELS: Record<string, string> = {
  pdf: "PDF",
  docx: "Word",
  doc: "Word",
  pptx: "PowerPoint",
  html: "HTML",
  htm: "HTML",
  md: "Markdown",
  markdown: "Markdown",
};

export function normalizeFileType(type: string | null | undefined, name?: string | null): string {
  const t = (type || "").toLowerCase().replace(/^\./, "");
  if (t) return t;
  const ext = name?.split(".").pop()?.toLowerCase();
  return ext && name?.includes(".") ? ext : "";
}

export function fileTypeLabel(type: string | null | undefined, name?: string | null): string {
  const t = normalizeFileType(type, name);
  return LABELS[t] ?? (t ? t.toUpperCase() : "File");
}

/** File-type icon in a soft tile. Decorative: pair it with the file name or type label. */
export function FileTypeIcon({
  type,
  name,
  className,
  size = "md",
}: {
  type?: string | null;
  name?: string | null;
  className?: string;
  size?: "sm" | "md" | "lg";
}) {
  const Icon = ICONS[normalizeFileType(type, name)] ?? FileText;
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary",
        size === "sm" && "size-5 [&_svg]:size-3",
        size === "md" && "size-7 [&_svg]:size-3.5",
        size === "lg" && "size-9 rounded-lg [&_svg]:size-[18px]",
        className,
      )}
    >
      <Icon />
    </span>
  );
}
