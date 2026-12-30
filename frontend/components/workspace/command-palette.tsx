"use client";

import { Library as LibraryIcon, MessageSquare, Moon, Plus, SquarePen, Sun, Upload } from "lucide-react";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { relativeTime } from "@/lib/format";
import { visibleNavItems } from "@/lib/roles";

import { useChatActions, useChatState } from "./chat-provider";
import { FileTypeIcon } from "./file-type-icon";
import { NAV_ITEMS, conversationHref, documentHref, libraryHref } from "./routes";
import { useSession } from "./session-provider";
import { useUI } from "./ui-provider";
import { useWorkspace } from "./workspace-provider";

/** Cmd/Ctrl+K: actions, navigation and a search over saved conversations. */
export function CommandPalette() {
  const router = useRouter();
  const { paletteOpen, setPaletteOpen } = useUI();
  const { conversations, lastViewedId } = useChatState();
  const { newChat } = useChatActions();
  const { openFilePicker, canUpload, uploadTarget, libraries, documents } = useWorkspace();
  const { role } = useSession();
  const { resolvedTheme, setTheme } = useTheme();

  const run = (fn: () => void) => {
    setPaletteOpen(false);
    // Let the dialog close (and restore focus) before acting.
    requestAnimationFrame(fn);
  };

  const chatHref =
    lastViewedId && conversations.some((c) => c.id === lastViewedId)
      ? conversationHref(lastViewedId)
      : "/app";

  return (
    <CommandDialog
      open={paletteOpen}
      onOpenChange={setPaletteOpen}
      title="Command palette"
      description="Start a new chat, go to a section, or search your conversations, libraries and documents."
      commandProps={{ loop: true }}
    >
      <CommandInput
        placeholder="Search chats, libraries, documents or commands…"
        className="focus-visible:ring-0 focus-visible:ring-offset-0"
      />
      <CommandList className="max-h-[min(60vh,420px)]">
        <CommandEmpty>Nothing matches that.</CommandEmpty>
        <CommandGroup heading="Actions">
          <CommandItem value="new chat" onSelect={() => run(newChat)}>
            <SquarePen aria-hidden />
            New chat
          </CommandItem>
          {canUpload && (
            <CommandItem value="upload documents add files" onSelect={() => run(openFilePicker)}>
              <Upload aria-hidden />
              Upload documents{uploadTarget ? ` to ${uploadTarget.name}` : ""}
            </CommandItem>
          )}
          <CommandItem value="new library create" onSelect={() => run(() => router.push("/app/library"))}>
            <Plus aria-hidden />
            New library
          </CommandItem>
          <CommandItem
            value="toggle theme dark light mode"
            onSelect={() => run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))}
          >
            {resolvedTheme === "dark" ? <Sun aria-hidden /> : <Moon aria-hidden />}
            Switch to {resolvedTheme === "dark" ? "light" : "dark"} theme
          </CommandItem>
        </CommandGroup>
        <CommandSeparator />
        <CommandGroup heading="Go to">
          {visibleNavItems(NAV_ITEMS, role).map((item) => {
            const Icon = item.icon;
            return (
              <CommandItem
                key={item.key}
                value={`go to ${item.label}`}
                onSelect={() => run(() => router.push(item.key === "chat" ? chatHref : item.href))}
              >
                <Icon aria-hidden />
                {item.label}
              </CommandItem>
            );
          })}
        </CommandGroup>
        {conversations.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Conversations">
              {conversations.map((c) => (
                <CommandItem
                  key={c.id}
                  value={`conversation ${c.id}`}
                  keywords={[
                    c.title,
                    ...c.messages
                      .filter((m) => m.role === "user")
                      .slice(0, 5)
                      .map((m) => m.content.slice(0, 200)),
                  ]}
                  onSelect={() => run(() => router.push(conversationHref(c.id)))}
                >
                  <MessageSquare aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {relativeTime(new Date(c.updatedAt))}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {libraries.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Libraries">
              {libraries.map((l) => (
                <CommandItem
                  key={l.library_id}
                  value={`library ${l.library_id}`}
                  keywords={[l.name, l.description ?? "", l.owner_email ?? ""]}
                  onSelect={() => run(() => router.push(libraryHref(l.library_id)))}
                >
                  <LibraryIcon aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {l.is_owner ? "Yours" : "Shared"}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
        {documents.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Documents">
              {documents.map((d) => (
                <CommandItem
                  key={d.document_id}
                  value={`document ${d.document_id}`}
                  keywords={[d.title, d.current_version?.original_filename ?? "", d.library_name ?? ""]}
                  onSelect={() => run(() => router.push(documentHref(d.library_id, d.document_id)))}
                >
                  <FileTypeIcon size="sm" type={d.file_type} name={d.current_version?.original_filename} />
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  {d.library_name && (
                    <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
                      {d.library_name}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        )}
      </CommandList>
    </CommandDialog>
  );
}
