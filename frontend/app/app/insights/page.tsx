import type { Metadata } from "next";

import { InsightsView } from "@/components/workspace/insights-view";

export const metadata: Metadata = { title: "Insights" };

export default function InsightsPage() {
  return <InsightsView />;
}
