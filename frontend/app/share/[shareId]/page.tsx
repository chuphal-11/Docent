import type { Metadata } from "next";

import { SharedConversationPage } from "@/components/share/shared-conversation-view";

export const metadata: Metadata = {
  title: "Shared chat",
  robots: { index: false, follow: false },
};

export default function SharePage({ params }: { params: { shareId: string } }) {
  return <SharedConversationPage shareId={decodeURIComponent(params.shareId)} />;
}
