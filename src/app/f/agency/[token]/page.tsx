import type { Metadata } from "next";
import { headers } from "next/headers";

import { adReportPeriodText } from "@/features/ad-report-links/components/ad-report-view";
import { AgencyReportView } from "@/features/agency-reports/components/agency-report-view";
import { monthText } from "@/features/agency-reports/public";
import { AGENCY_REPORT_MESSAGES, getPublicAgencyReport } from "@/features/agency-reports/public-server";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }> };

/**
 * WAB-05 for CHN-02: the link's preview is always the generic one, for people and bots alike, so the metadata never reads the
 * page (a read counts a view) and never names the business. Not for search engines, and the secret address never leaves in a
 * Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.agency;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

/**
 * CHN-02: the monthly report a business approved and sent to a client, through a secret link: no sign-in and no cookies; the
 * business's name and brand, the month and the stored numbers only.
 */
export default async function PublicAgencyReportPage({ params }: Props) {
  const { token } = await params;
  // a listed preview bot gets one line, and the report is never read for it (no view counted)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{PREVIEW_TEXTS.agency.what}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPublicAgencyReport(token, clientIp(await headers())));

  if (typeof page === "string") {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <h1 className="sr-only">דוח חודשי</h1>
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {AGENCY_REPORT_MESSAGES[page]}
        </p>
        <PublicPageFooter builtWith={false} />
      </main>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour, corrected for contrast
    <BrandScope color={page.color}>
      <main className="mx-auto min-h-dvh w-full max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-10">
        <PublicBrandHeader
          logoUrl={logoPublicUrl(page.logoPath)}
          business={page.business}
          title={`דוח חודשי: ${monthText(page.month)}`}
          subtitle={`${page.business} · ${adReportPeriodText(page)}`}
        />
        <AgencyReportView report={page} />
        <PublicPageFooter builtWith={page.builtWith} />
      </main>
    </BrandScope>
  );
}
