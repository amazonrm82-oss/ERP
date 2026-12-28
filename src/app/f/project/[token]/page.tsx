import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { ProjectStatusView } from "@/features/project-status/components/project-status-view";
import { getPublicProjectStatus, PROJECT_STATUS_MESSAGES } from "@/features/project-status/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }> };

/**
 * WAB-05 for PRJ-07: the link's preview is always the generic one, for people and bots alike, so the metadata never reads the
 * page (no view is counted for it) and never names the business or the project. Not for search engines, and the secret
 * address never leaves in a Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.project;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

/**
 * PRJ-07 (owner (906) ב): a project's status for the customer through its secret link: no sign-in and no cookies; the stage,
 * the progress, the dates and the business's update, in the business's logo and colour.
 */
export default async function PublicProjectStatusPage({ params }: Props) {
  const { token } = await params;
  // a listed preview bot gets one line, and the page is never read for it (no view counted)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{PREVIEW_TEXTS.project.what}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPublicProjectStatus(token, clientIp(await headers())));

  if (typeof page === "string") {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <h1 className="sr-only">עדכון פרויקט</h1>
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {PROJECT_STATUS_MESSAGES[page]}
        </p>
        <PublicPageFooter builtWith={false} />
      </main>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour, corrected for contrast
    <BrandScope color={page.color}>
      <main className="mx-auto min-h-dvh w-full max-w-2xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
        <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.businessName} title={<bdi>{page.name}</bdi>} subtitle={page.businessName} />
        <ProjectStatusView status={page} />
        <PublicPageFooter builtWith={page.builtWith} />
      </main>
    </BrandScope>
  );
}
