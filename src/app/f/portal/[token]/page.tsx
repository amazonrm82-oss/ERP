import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { PortalTicketForm } from "@/features/customer-portal/components/portal-ticket-form";
import { PortalView } from "@/features/customer-portal/components/portal-view";
import { portalTicketPath } from "@/features/customer-portal/public";
import { getPublicPortal, PORTAL_MESSAGES } from "@/features/customer-portal/public-server";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * WAB-05 for PTL-02: the link's preview is always the generic one, for people and bots alike, so the metadata never reads the
 * page (no view is counted for it) and never names the business or the customer. Not for search engines, and the secret
 * address never leaves in a Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.portal;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

/**
 * PTL-02..PTL-04 (owner (904) ב): the customer's portal through its secret link: no sign-in and no cookies; the quotes,
 * documents and payment links waiting for the customer, in the business's logo and colour.
 */
export default async function PublicPortalPage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  // a listed preview bot gets one line, and the portal is never read for it (no view counted)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{PREVIEW_TEXTS.portal.what}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPublicPortal(token, clientIp(await headers())));

  if (typeof page === "string") {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <h1 className="sr-only">אזור אישי</h1>
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {PORTAL_MESSAGES[page]}
        </p>
        <PublicPageFooter builtWith={false} />
      </main>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour, corrected for contrast
    <BrandScope color={page.color}>
      <main className="mx-auto min-h-dvh w-full max-w-2xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
        <PublicBrandHeader
          logoUrl={logoPublicUrl(page.logoPath)}
          business={page.businessName}
          title={page.customerName ? <>האזור האישי של <bdi>{page.customerName}</bdi></> : "האזור האישי שלך"}
          subtitle={page.businessName}
        />
        {query.gone ? (
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            הפריט כבר אינו זמין מכאן. לפרטים פנו לעסק.
          </p>
        ) : null}
        <PortalView token={token} portal={page} />
        {/* TKT-02 portal tickets: only while a ticket can be opened (the tickets key and a writable business) */}
        {page.ticketForm ? <PortalTicketForm submitPath={portalTicketPath(token)} /> : null}
        <PublicPageFooter builtWith={page.builtWith} />
      </main>
    </BrandScope>
  );
}
