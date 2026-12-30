import type { Metadata } from "next";
import type { ReactNode } from "react";

import { PublicShell } from "@/components/public-shell";
import { innerPageSignupHref } from "@/features/landing/measure";
import { paths } from "@/lib/paths";

// public and useful to find (LND-11)
export const metadata: Metadata = { robots: { index: true, follow: true } };

export default function HelpLayout({ children }: { children: ReactNode }) {
  // owner, 30 December 2026: every /help page's sign-up button counts through /go/signup with src=help
  return <PublicShell signupHref={innerPageSignupHref(paths.help)}>{children}</PublicShell>;
}
