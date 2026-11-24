import type { Metadata } from "next";
import { headers } from "next/headers";

import { PublicPageFooter } from "@/features/branding/components/public-page";
import { WaitlistStopConfirm } from "@/features/landing/components/waitlist-stop-confirm";
import { WAITLIST_STOP_TEXTS } from "@/features/landing/waitlist-email";
import { getWaitlistStopPage } from "@/features/landing/waitlist-stop-server";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview } from "@/lib/link-preview";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }> };

/** Always the generic preview (the metadata never reads the page); not indexed; no Referer. */
export async function generateMetadata(): Promise<Metadata> {
  return { ...genericPreview(WAITLIST_STOP_TEXTS.preview, WAITLIST_STOP_TEXTS.previewDescription), referrer: "no-referrer" };
}

const MESSAGES = {
  "not-found": WAITLIST_STOP_TEXTS.notFound,
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": WAITLIST_STOP_TEXTS.notConfigured,
} as const;

/**
 * LND-13's sender (owner (491) א): the unsubscribe link of the landing waitlist's one email, without sign-in. Mexuz's own
 * page (not a business's), so it is not branded. Opening it changes nothing; the button takes the address off the list.
 */
export default async function WaitlistStopPage({ params }: Props) {
  const { token } = await params;
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{WAITLIST_STOP_TEXTS.preview}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getWaitlistStopPage(token, clientIp(await headers())));

  return (
    <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
      <h1 className="text-2xl font-semibold">{WAITLIST_STOP_TEXTS.title}</h1>
      <div className="mt-6">
        {typeof page === "string" ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {MESSAGES[page]}
          </p>
        ) : (
          <WaitlistStopConfirm token={token} plan={page.plan} removed={page.status === "removed"} />
        )}
      </div>
      <PublicPageFooter builtWith={false} className="mt-10" />
    </main>
  );
}
