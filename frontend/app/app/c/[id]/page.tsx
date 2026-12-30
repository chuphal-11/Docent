import type { Metadata } from "next";

import { ChatRoute } from "@/components/workspace/chat-thread";

// The title needs the signed-in user's token, so the client sets document.title
// once the conversation loads from the API.
export const metadata: Metadata = { title: "Conversation" };

export default function ConversationPage() {
  return <ChatRoute />;
}
