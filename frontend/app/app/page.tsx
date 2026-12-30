import type { Metadata } from "next";

import { ChatRoute } from "@/components/workspace/chat-thread";

export const metadata: Metadata = { title: "New chat" };

export default function NewChatPage() {
  return <ChatRoute />;
}
