"use client";

import { Check, Copy, Link2, Link2Off, Loader2, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Conversation } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useChatActions } from "./chat-provider";
import { IconButton } from "./icon-button";

export function shareUrl(shareId: string): string {
  const path = `/share/${encodeURIComponent(shareId)}`;
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Chat header button + dialog: create, copy or revoke a read-only link. */
export function ShareButton({ conversation, className }: { conversation: Conversation; className?: string }) {
  const [open, setOpen] = useState(false);
  if (conversation.draft) return null;
  return (
    <>
      <IconButton
        label={conversation.shareId ? "Shared — manage link" : "Share"}
        side="bottom"
        onClick={() => setOpen(true)}
        className={cn(conversation.shareId && "text-primary", className)}
      >
        <Share2 aria-hidden />
      </IconButton>
      <ShareDialog conversation={conversation} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function ShareDialog({
  conversation,
  open,
  onOpenChange,
}: {
  conversation: Conversation;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { share, unshare } = useChatActions();
  const [busy, setBusy] = useState<"create" | "revoke" | null>(null);
  const [copied, setCopied] = useState(false);
  const shareId = conversation.shareId;
  const url = shareId ? shareUrl(shareId) : "";

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy", { description: "Select the link and copy it yourself." });
    }
  };

  const create = async () => {
    setBusy("create");
    try {
      const id = await share(conversation.id);
      await copy(shareUrl(id));
    } catch (e) {
      toast.error("Couldn't create the link", { description: errorMessage(e, "Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  const revoke = async () => {
    setBusy("revoke");
    try {
      await unshare(conversation.id);
      toast.success("Link revoked", { description: "People with the old link can no longer open it." });
    } catch (e) {
      toast.error("Couldn't revoke the link", { description: errorMessage(e, "Please try again.") });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Share this chat</DialogTitle>
          <DialogDescription>
            Anyone signed in to Docent who has the link can read the questions and answers. Citations show
            titles and quoted passages only; the link doesn&apos;t open your libraries.
          </DialogDescription>
        </DialogHeader>

        {shareId ? (
          <div className="mt-2 space-y-2">
            <label htmlFor="share-link" className="text-sm font-medium">
              Read-only link
            </label>
            <div className="flex gap-2">
              <input
                id="share-link"
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
                className="h-10 min-w-0 flex-1 rounded-lg border border-input/60 bg-muted/50 px-3 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary/20 coarse:h-11"
              />
              <Button type="button" className="h-10 coarse:h-11" onClick={() => void copy(url)}>
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              New messages you add later are visible through the same link.
            </p>
          </div>
        ) : (
          <div className="mt-2 flex items-start gap-3 rounded-lg border border-dashed px-4 py-3.5 text-sm text-muted-foreground">
            <Link2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            Not shared. Creating a link doesn&apos;t notify anyone; send it to the people you choose.
          </div>
        )}

        <DialogFooter className="mt-4 gap-2 sm:justify-between">
          {shareId ? (
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => void revoke()}
              disabled={busy !== null}
            >
              {busy === "revoke" ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <Link2Off aria-hidden />
              )}
              Stop sharing
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Done
            </Button>
            {!shareId && (
              <Button onClick={() => void create()} disabled={busy !== null}>
                {busy === "create" ? <Loader2 className="animate-spin" aria-hidden /> : <Link2 aria-hidden />}
                Create link
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
