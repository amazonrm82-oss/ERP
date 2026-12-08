import type { Metadata } from "next";

import { PublicShell } from "@/components/public-shell";
import { DeveloperDocs } from "@/features/developers/components/developer-docs";
import { API_BASE_PATH, buildOpenApiDocument } from "@/features/developers/openapi";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";
import { configuredSiteUrl } from "@/lib/site-origin";

export const metadata: Metadata = publicPageMetadata({
  title: `תיעוד למפתחים | ${APP_NAME}`,
  absoluteTitle: true,
  description: "תיעוד ה-API של Mexuz: התחברות במפתח, מגבלות קצב, שגיאות, ופעולות על לידים, אנשי קשר, חברות, עסקאות, משימות, הערות ומוצרים.",
  path: paths.developers,
  index: true,
});

// API-06 (owner's answer (637) א): public, static, rendered from the OpenAPI document (src/features/developers/openapi.ts).
// No database, no key, no visitor input; every example is made up.
export default function DevelopersPage() {
  const site = configuredSiteUrl();
  const base = site ? new URL(API_BASE_PATH, site).toString() : API_BASE_PATH;
  return (
    <PublicShell>
      <DeveloperDocs doc={buildOpenApiDocument()} base={base} />
    </PublicShell>
  );
}
