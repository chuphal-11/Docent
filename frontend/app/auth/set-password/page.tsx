import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";
import { SetPasswordForm } from "@/components/auth/set-password-form";

export const metadata: Metadata = { title: "Choose a password", robots: { index: false, follow: false } };

export default function SetPasswordPage() {
  return (
    <AuthShell>
      <SetPasswordForm />
    </AuthShell>
  );
}
