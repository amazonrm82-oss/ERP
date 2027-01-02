import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
// Next's own list of bots that get the metadata in <head> before the body (no streamed metadata)
import { HTML_LIMITED_BOT_UA_RE } from "next/dist/shared/lib/router/utils/html-bots";

/**
 * WAB-05 (review L3): Next's default list plus the two preview fetchers of src/lib/preview-bots.ts it lacks, so their
 * link preview reads the Open Graph tags in <head> instead of a streamed tail. Setting the option replaces the default list,
 * so the default is kept whole (unit test `next-config-bots`).
 */
export const HTML_LIMITED_BOTS = new RegExp(`${HTML_LIMITED_BOT_UA_RE.source}|TelegramBot|Facebot`, "i");

const nextConfig: NextConfig = {
  // The dev-only "N" badge sits in the bottom corner, over the phone bottom bar
  // (and the e2e clicks there). Errors are still shown in development.
  devIndicators: false,
  htmlLimitedBots: HTML_LIMITED_BOTS,
  // OPS-05: the browser learns Vercel's environment from the build (VERCEL_ENV is server-only); Sentry runs only in production
  env: { NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.VERCEL_ENV ?? "" },
  async headers() {
    return [
      {
        // The app itself must never be framed by another site (clickjacking); nor the QR scan route, whose page
        // before an external link (BIZ-03) names the business on our domain, nor the customer's statement page (BAL-04),
        // which shows a customer's debts, nor the preferences and unsubscribe pages (CNS-09/10), nor a document for signature
        // (SGN-02: a signature must never be clicked inside another site), nor a library item sent by a tracked link (LIB-02), nor the prefill form that shows a person's details (BIZ-05), nor the daily summary's stop link (USR-11), nor the landing waitlist's unsubscribe link (LND-13), nor the shared lead quality report (ADS-06) or the monthly report to a client (CHN-02), nor the customer's NPS answer page (RET-03), nor the shared project status page (PRJ-07), nor a landing page (CMP-06, owner (1158) ב). Same prefixes as NOT_EMBEDDABLE_PUBLIC_PREFIXES in src/lib/csp.ts.
        source: "/((?!f/(?!q/|statement/|doc/|prefs/|unsub/|sign/|lib/|fill/|digest-stop/|waitlist-stop/|ads/|agency/|portal/|nps/|csat/|project/|lp/)).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        // Public lead forms are made to be embedded in customers' websites (every /f/ page but the QR scan route and
        // the statement page, the preferences and unsubscribe pages and the signing page).
        source: "/f/((?!q/|statement/|doc/|prefs/|unsub/|sign/|lib/|fill/|digest-stop/|waitlist-stop/|ads/|agency/|portal/|nps/|csat/|project/|lp/).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors *" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        // The statement page (BAL-04) is never framed (the block above) and, like every customer page, sends no
        // referrer: its address holds the secret token. Later keys override the block above.
        source: "/f/statement/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        // CNS-09 / CNS-10 (preferences, unsubscribe), SGN-02 (signing), LIB-02 (a tracked library link), BIZ-05 (the prefill
        // form, RVW-111), USR-11 (the summary's stop link), PTL-02 (the customer portal), CMP-06 (a landing page, owner (1158) ב) and BIZ-03's page before a link (the scan route sets it too): like
        // the statement page, never framed, no referrer. Every prefix of NOT_EMBEDDABLE_PUBLIC_PREFIXES (tests/unit/csp.test.ts).
        source: "/f/:page(q|doc|prefs|unsub|sign|lib|fill|digest-stop|waitlist-stop|ads|agency|portal|nps|csat|project|lp)/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
        ],
      },
      {
        // The service worker must always be fetched fresh, or a fix never reaches installed browsers.
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
    ];
  },
};

/**
 * OPS-05: Sentry's build step only uploads source maps, and only while the owner has set SENTRY_AUTH_TOKEN, SENTRY_ORG and
 * SENTRY_PROJECT in Vercel; the maps are deleted from the build after the upload, so they are never served. Without the three
 * the config is left as it is and the build needs nothing from Sentry. No build-time instrumentation, no tunnel route, no
 * telemetry: Sentry itself is started at run time by src/instrumentation.ts and src/instrumentation-client.ts.
 */
export function sourceMapUploadReady(env: Record<string, string | undefined>): boolean {
  return ["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT"].every((name) => (env[name] ?? "").trim() !== "");
}

export default sourceMapUploadReady(process.env)
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      silent: true,
      telemetry: false,
      widenClientFileUpload: false,
      buildTimeInstrumentation: false,
      webpack: { autoInstrumentServerFunctions: false, autoInstrumentMiddleware: false, autoInstrumentAppDirectory: false },
      sourcemaps: { deleteSourcemapsAfterUpload: true },
    })
  : nextConfig;
