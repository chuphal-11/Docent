import type { Metadata } from "next";
import { Suspense } from "react";

import { AuthShell } from "@/components/auth/auth-shell";
import { ConfirmHandler } from "@/components/auth/confirm-handler";

export const metadata: Metadata = { title: "Signing in", robots: { index: false, follow: false } };

export default function ConfirmPage() {
  return (
    <AuthShell>
      <Suspense>
        <ConfirmHandler />
      </Suspense>
    </AuthShell>
  );
}
