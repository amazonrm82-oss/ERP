import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// FXC-05 (a database read must look at its error, src/lib/db-read.ts) and DSN-06 (colours and sizes of the design system)
const readAndDesignSelectors = [
  {
    selector:
      "VariableDeclarator[init.type='AwaitExpression'] > ObjectPattern.id:has(> Property[key.name='data']):not(:has(> Property[key.name='error']))",
    message: "A database read must check its error: destructure `error` too, or use must() from @/lib/db-read.",
  },
  {
    selector: "MemberExpression[property.name='data'][object.type='AwaitExpression']",
    message: "A database read must check its error: use must() from @/lib/db-read.",
  },
  // DSN-06: colours and font sizes come from the design system (src/app/globals.css)
  ...["Literal", "TemplateElement"].flatMap((node) => {
    const value = node === "Literal" ? "value" : "value.raw";
    return [
      {
        selector: `${node}[${value}=/(^|[\\s:])(bg|text|border|ring|outline|fill|stroke|from|via|to|decoration|divide|shadow|caret|placeholder)-(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)\\b/]`,
        message: "Use a colour of the design system (bg-surface, text-ink-soft, text-on-accent…), not a Tailwind palette colour (DSN-06).",
      },
      {
        selector: `${node}[${value}=/-\\[(#|rgb|hsl)/]`,
        message: "Colours are defined only in src/app/globals.css (DSN-06).",
      },
      {
        selector: `${node}[${value}=/(^|[\\s:])text-\\[[0-9.]+(rem|px|em)\\]/]`,
        message: "Use a size of the type scale (text-2xs, text-caption, text-sm, text-md, text-lead…), not a font size written here (DSN-06).",
      },
    ];
  }),
];

// IMP-04 (owner (160) א, (421) א): SUPABASE_JWT_SECRET (the project's JWT secret, as strong as the service key) and
// BACKGROUND_JWT_PRIVATE_JWK (the private half of the standby ES256 signing key the owner imported into Supabase, just as
// strong) are read in ONE file only, the background job worker's signer. Their names anywhere else in src are refused:
// process.env.X, process.env["X"] and destructuring alike.
const JWT_SECRET_SIGNER = "src/features/background/user-token.ts";
const jwtSecretSelectors = ["SUPABASE_JWT_SECRET", "BACKGROUND_JWT_PRIVATE_JWK"].flatMap((name) =>
  [
    `MemberExpression[property.name='${name}']`,
    `MemberExpression[property.value='${name}']`,
    `Property[key.name='${name}']`,
    `Property[key.value='${name}']`,
    `Literal[value='${name}']`,
    `TemplateElement[value.raw=/${name}/]`,
  ].map((selector) => ({
    selector,
    message: `${name} is read only by the background job worker's signer (src/features/background/user-token.ts), owner (160) א and (421) א.`,
  })),
);

// FXS-12 (owner (281) א): SUPABASE_SECRET_KEY (the project's sb_secret_ key) is read in ONE file only, the sign-in
// forwarding client, and only the auth actions import that file.
const AUTH_FORWARDER = "src/lib/supabase/auth-forwarding-server.ts";
const AUTH_ACTIONS = "src/features/auth/actions.ts";
const secretKeySelectors = [
  "MemberExpression[property.name='SUPABASE_SECRET_KEY']",
  "MemberExpression[property.value='SUPABASE_SECRET_KEY']",
  "Property[key.name='SUPABASE_SECRET_KEY']",
  "Property[key.value='SUPABASE_SECRET_KEY']",
  "Literal[value='SUPABASE_SECRET_KEY']",
  "TemplateElement[value.raw=/SUPABASE_SECRET_KEY/]",
].map((selector) => ({
  selector,
  message: "SUPABASE_SECRET_KEY is read only by the sign-in forwarding client (src/lib/supabase/auth-forwarding-server.ts), owner (281) א.",
}));
// SMS-05 (owner (318) א): the InforU platform account's keys (INFORU_USERNAME, INFORU_API_TOKEN, INFORU_SENDER,
// INFORU_WEBHOOK_SECRET) are read in ONE file only, the adapter; the webhook routes ask it for the secret check.
const INFORU_ADAPTER = "src/features/messaging/providers/inforu.ts";
const inforuKeySelectors = [
  "MemberExpression[property.name=/^INFORU_/]",
  "MemberExpression[property.value=/^INFORU_/]",
  "Property[key.name=/^INFORU_/]",
  "Property[key.value=/^INFORU_/]",
  "Literal[value=/^INFORU_/]",
  "TemplateElement[value.raw=/INFORU_[A-Z]/]",
].map((selector) => ({
  selector,
  message: "The InforU keys are read only by the adapter (src/features/messaging/providers/inforu.ts), owner (318) א.",
}));
// EML-01 (owner (268) א): the Resend platform account's settings (RESEND_API_KEY, RESEND_FROM) are read in ONE file only,
// the adapter.
const RESEND_ADAPTER = "src/features/messaging/providers/resend.ts";
const resendKeySelectors = [
  "MemberExpression[property.name=/^RESEND_/]",
  "MemberExpression[property.value=/^RESEND_/]",
  "Property[key.name=/^RESEND_/]",
  "Property[key.value=/^RESEND_/]",
  "Literal[value=/^RESEND_/]",
  "TemplateElement[value.raw=/RESEND_[A-Z]/]",
].map((selector) => ({
  selector,
  message: "The Resend keys are read only by the adapter (src/features/messaging/providers/resend.ts), owner (268) א.",
}));
// AI-01 (owner (520) א): the Anthropic platform account's key (ANTHROPIC_API_KEY) is read in ONE file only, the adapter.
const ANTHROPIC_ADAPTER = "src/features/ai/providers/anthropic.ts";
const anthropicKeySelectors = [
  "MemberExpression[property.name='ANTHROPIC_API_KEY']",
  "MemberExpression[property.value='ANTHROPIC_API_KEY']",
  "Property[key.name='ANTHROPIC_API_KEY']",
  "Property[key.value='ANTHROPIC_API_KEY']",
  "Literal[value=/ANTHROPIC_API_KEY/]",
  "TemplateElement[value.raw=/ANTHROPIC_API_KEY/]",
].map((selector) => ({
  selector,
  message: "The Anthropic key is read only by the adapter (src/features/ai/providers/anthropic.ts), owner (520) א.",
}));
// RVW-208: the WhatsApp Cloud webhook's secrets (WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN) are read in ONE file only, the
// webhook's pure handler; the fake inbound-email webhook's secret (FAKE_INBOUND_EMAIL_SECRET) only by the provider choice.
const WHATSAPP_WEBHOOK = "src/features/whatsapp/cloud/webhook.ts";
const whatsappSecretSelectors = [
  "MemberExpression[property.name=/^WHATSAPP_(APP_SECRET|VERIFY_TOKEN)$/]",
  "MemberExpression[property.value=/^WHATSAPP_(APP_SECRET|VERIFY_TOKEN)$/]",
  "Property[key.name=/^WHATSAPP_(APP_SECRET|VERIFY_TOKEN)$/]",
  "Property[key.value=/^WHATSAPP_(APP_SECRET|VERIFY_TOKEN)$/]",
  "Literal[value=/WHATSAPP_(APP_SECRET|VERIFY_TOKEN)/]",
  "TemplateElement[value.raw=/WHATSAPP_(APP_SECRET|VERIFY_TOKEN)/]",
].map((selector) => ({
  selector,
  message: "The WhatsApp webhook's secrets are read only by src/features/whatsapp/cloud/webhook.ts (RVW-208).",
}));
const INBOUND_EMAIL_SELECT = "src/features/inbound-email/providers/select.ts";
const inboundEmailSecretSelectors = [
  "MemberExpression[property.name='FAKE_INBOUND_EMAIL_SECRET']",
  "MemberExpression[property.value='FAKE_INBOUND_EMAIL_SECRET']",
  "Property[key.name='FAKE_INBOUND_EMAIL_SECRET']",
  "Property[key.value='FAKE_INBOUND_EMAIL_SECRET']",
  "Literal[value=/FAKE_INBOUND_EMAIL_SECRET/]",
  "TemplateElement[value.raw=/FAKE_INBOUND_EMAIL_SECRET/]",
].map((selector) => ({
  selector,
  message: "FAKE_INBOUND_EMAIL_SECRET is read only by src/features/inbound-email/providers/select.ts (RVW-208).",
}));
// CAP-13 (owner (818) א): the TikTok webhook's App Secret is read in ONE file only, the webhook's entry.
const TIKTOK_WEBHOOK = "src/features/tiktok-leads/webhook.ts";
const tiktokSecretSelectors = [
  "MemberExpression[property.name='TIKTOK_APP_SECRET']",
  "MemberExpression[property.value='TIKTOK_APP_SECRET']",
  "Property[key.name='TIKTOK_APP_SECRET']",
  "Property[key.value='TIKTOK_APP_SECRET']",
  "Literal[value=/TIKTOK_APP_SECRET/]",
  "TemplateElement[value.raw=/TIKTOK_APP_SECRET/]",
].map((selector) => ({
  selector,
  message: "TIKTOK_APP_SECRET is read only by src/features/tiktok-leads/webhook.ts (CAP-13).",
}));
// CAP-13 review M1: the owner's switch for Google Ads leads (GOOGLE_ADS_LEADS_ENABLED) is read in ONE file only.
const GOOGLE_LEADS_SWITCH = "src/features/google-ads-leads/enabled.ts";
const googleSwitchSelectors = [
  "MemberExpression[property.name='GOOGLE_ADS_LEADS_ENABLED']",
  "MemberExpression[property.value='GOOGLE_ADS_LEADS_ENABLED']",
  "Property[key.name='GOOGLE_ADS_LEADS_ENABLED']",
  "Property[key.value='GOOGLE_ADS_LEADS_ENABLED']",
  "Literal[value=/GOOGLE_ADS_LEADS_ENABLED/]",
  "TemplateElement[value.raw=/GOOGLE_ADS_LEADS_ENABLED/]",
].map((selector) => ({
  selector,
  message: "GOOGLE_ADS_LEADS_ENABLED is read only by src/features/google-ads-leads/enabled.ts (CAP-13 review M1).",
}));
// every block below keeps these; the adapter's own block drops only the Anthropic rule, and each secret's one reader drops
// only its own rule
const secretReaderSelectors = [...whatsappSecretSelectors, ...inboundEmailSecretSelectors, ...tiktokSecretSelectors, ...googleSwitchSelectors];
const baseSelectors = [...readAndDesignSelectors, ...anthropicKeySelectors].concat(secretReaderSelectors);
// BIL-03 (owner (419) א, (461) ב): the billing provider's settings and secrets (BILLING_PROVIDER, FAKE_BILLING_*, and a real
// provider's keys under BILLING_PROVIDER_*) are read in ONE file only, the provider choice.
const BILLING_PROVIDER_READER = "src/features/subscription-billing/providers/select.ts";
const billingKeySelectors = [
  "MemberExpression[property.name=/^(BILLING_PROVIDER|FAKE_BILLING_)/]",
  "MemberExpression[property.value=/^(BILLING_PROVIDER|FAKE_BILLING_)/]",
  "Property[key.name=/^(BILLING_PROVIDER|FAKE_BILLING_)/]",
  "Property[key.value=/^(BILLING_PROVIDER|FAKE_BILLING_)/]",
  "Literal[value=/^(BILLING_PROVIDER|FAKE_BILLING_)/]",
  "TemplateElement[value.raw=/(BILLING_PROVIDER|FAKE_BILLING_)/]",
].map((selector) => ({
  selector,
  message: "The billing provider's settings are read only by src/features/subscription-billing/providers/select.ts, owner (461) ב.",
}));
// BIL-03 delta review L2: PUSH_DISPATCH_SECRET (the shared server secret the database also holds) is read only by these files;
// a new reader fails lint until it is added here.
const PUSH_SECRET_READERS = [
  "src/features/jobs/run-server.ts",
  "src/features/meta-leads/webhook.ts",
  "src/features/tiktok-leads/sweep.ts",
  "src/features/files/cleanup-server.ts",
  "src/features/notifications/push-server.ts",
];
const pushSecretSelectors = [
  "MemberExpression[property.name='PUSH_DISPATCH_SECRET']",
  "MemberExpression[property.value='PUSH_DISPATCH_SECRET']",
  "Property[key.name='PUSH_DISPATCH_SECRET']",
  "Property[key.value='PUSH_DISPATCH_SECRET']",
  "Literal[value='PUSH_DISPATCH_SECRET']",
  "TemplateElement[value.raw=/PUSH_DISPATCH_SECRET/]",
].map((selector) => ({
  selector,
  message: "PUSH_DISPATCH_SECRET is read only by the files in PUSH_SECRET_READERS (eslint.config.mjs).",
}));
// BIL-03, owner (464) ב: the secret that signs a saved payment method (BILLING_METHOD_SIGNING_SECRET, the database holds the same
// value as app.settings billing_method_signing_secret) is read in ONE file only; PUSH_DISPATCH_SECRET is not used for it.
const BILLING_METHOD_SIGNER = "src/features/subscription-billing/binding-server.ts";
const signingSecretSelectors = [
  "MemberExpression[property.name='BILLING_METHOD_SIGNING_SECRET']",
  "MemberExpression[property.value='BILLING_METHOD_SIGNING_SECRET']",
  "Property[key.name='BILLING_METHOD_SIGNING_SECRET']",
  "Property[key.value='BILLING_METHOD_SIGNING_SECRET']",
  "Literal[value='BILLING_METHOD_SIGNING_SECRET']",
  "TemplateElement[value.raw=/BILLING_METHOD_SIGNING_SECRET/]",
].map((selector) => ({
  selector,
  message: "BILLING_METHOD_SIGNING_SECRET is read only by src/features/subscription-billing/binding-server.ts, owner (464) ב.",
}));
const authForwarderPattern = {
  regex: "(^@/lib/supabase/auth-forwarding-server$|/auth-forwarding-server$)",
  message: "Only the auth actions (src/features/auth/actions.ts) use the sign-in forwarding client (FXS-12, owner (281) א).",
};

// Owner (275) א: TURNSTILE_SECRET_KEY (Cloudflare Turnstile's secret) is read in ONE server file only, the check the auth
// actions run before Supabase. Its name anywhere else in src is refused.
const TURNSTILE_VERIFIER = "src/features/auth/turnstile-server.ts";
const turnstileSecretSelectors = [
  "MemberExpression[property.name='TURNSTILE_SECRET_KEY']",
  "MemberExpression[property.value='TURNSTILE_SECRET_KEY']",
  "Property[key.name='TURNSTILE_SECRET_KEY']",
  "Property[key.value='TURNSTILE_SECRET_KEY']",
  "Literal[value='TURNSTILE_SECRET_KEY']",
  "TemplateElement[value.raw=/TURNSTILE_SECRET_KEY/]",
].map((selector) => ({
  selector,
  message: "TURNSTILE_SECRET_KEY is read only by the Turnstile check (src/features/auth/turnstile-server.ts), owner (275) א.",
}));

// FXC-08: the service-role key has only the uses listed (CLAUDE.md, hard rule 5); a new one is the owner's decision
const serviceKeyAllowList = {
  ignores: [
    "src/lib/supabase/service.ts",
    "src/features/intake/server.ts",
    "src/features/intake/public-form.ts",
    "src/features/notifications/push-server.ts",
    "src/features/files/cleanup-server.ts",
    // CAL-07: the personal calendar feed, approved public secret-link pattern (owner, 8 October 2026)
    "src/features/calendar-feed/feed-server.ts",
    // CAL-10: the public booking page, approved public secret-link pattern (owner, 8 October 2026)
    "src/features/booking/public-server.ts",
    // BIZ-02: the public business card, approved public secret-link pattern (owner, 13 October 2026)
    "src/features/business-cards/public-server.ts",
    // QUO-08: the customer's quote page, approved public secret-link pattern (owner, 8 October 2026)
    "src/features/quotes/public-server.ts",
    // WAB-05: link previews for listed preview bots, approved public secret-link pattern (owner, 27 October 2026)
    "src/features/link-preview/preview-server.ts",
    // BIZ-03: the QR scan counter, approved public secret-link pattern (owner, 13 October 2026)
    "src/features/qr-codes/scan-server.ts",
    // SPD-07: the site widget's script and short form, approved public secret-link pattern (owner, 13 October 2026)
    "src/features/site-widgets/public-server.ts",
    // ORD-05: the customer's order confirmation page, approved public secret-link pattern (owner, 20 October 2026)
    "src/features/orders/public-server.ts",
    // BAL-04: the customer's statement page, approved public secret-link pattern (owner, 8 October 2026)
    "src/features/statements/public-server.ts",
    // DOC-15: the customer's document page and its file, approved public secret-link pattern (owner, 18 November 2026)
    "src/features/document-links/public-server.ts",
    // PTL-02..PTL-04: the customer portal and its item opener, approved public secret-link pattern (owner (904) ב, 26 December 2026)
    "src/features/customer-portal/public-server.ts",
    // PRJ-07: a project's status for the customer, approved public secret-link pattern (owner (906) ב)
    "src/features/project-status/public-server.ts",
    // ADS-06: the shared lead quality report, approved public secret-link pattern (owner's answer (790) א)
    "src/features/ad-report-links/public-server.ts",
    // CHN-02: the monthly report to a client, approved public secret-link pattern (as ADS-06; an approved report only)
    "src/features/agency-reports/public-server.ts",
    // LIB-02: a library item sent by a tracked link, approved public secret-link pattern (owner, 11 November 2026)
    "src/features/library-links/public-server.ts",
    // CHN-03: the accountant's download of a document's file, after the person's own session got a ticket (owner (828) ב)
    "src/features/accountant/file-server.ts",
    // EML-06: a customer email's open pixel and counted click, approved public secret-link pattern (owner's answer (782) א)
    "src/features/email-tracking/public-server.ts",
    // BIZ-01: the public business page, approved public secret-link pattern (owner, 11 November 2026, answer (271) ב)
    "src/features/business-page/public-server.ts",
    // CMP-06: landing pages, approved public secret-link pattern under BIZ-01's conditions (owner (1139) ב)
    "src/features/landing-pages/public-server.ts",
    // BIZ-05: the prefill form that fills an existing record, approved public secret-link pattern (owner, 11 November 2026,
    // answer (271) ב): public.prefill_public, public.prefill_public_submit
    "src/features/prefill-links/public-server.ts",
    // RET-03 follow-up: the customer's NPS answer page, approved public secret-link pattern (owner's answer (923) א, 27 December
    // 2026): public.nps_public, public.nps_public_submit
    "src/features/nps-survey/public-server.ts",
    // TKT-05: the customer's answer page of a closed ticket's satisfaction survey, approved public secret-link pattern
    // (owner's answer (1031) א, 28 December 2026): public.ticket_survey_public, public.ticket_survey_public_submit
    "src/features/ticket-survey/public-server.ts",
    // USR-11 / WAB-03 (owner (377) ב, 15 November 2026): the daily summary's one-click stop link, approved public secret-link
    // pattern: public.digest_stop
    "src/features/digest/stop-server.ts",
    // CNS-09 / CNS-10: the customer's preferences page and unsubscribe link, approved public secret-link pattern (owner's
    // answer (225) א, 10 November 2026)
    "src/features/preferences/public-server.ts",
    // QUO-06 follow-ups (owner, 26 October 2026): the server alone writes a quote's PDF (public.quote_pdf_store), and the
    // customer downloads it from the quote's link (public.quote_public_pdf)
    "src/features/quotes/pdf-store-server.ts",
    "src/features/quotes/pdf-public-server.ts",
    // QUO-09 signed PDF (owner (3) א, (33) ב): the customer's route and staff's write of an accepted quote's signed PDF
    "src/features/quotes/signed-pdf-server.ts",
    // ORD-05 PDF (owner, 1 November 2026, answer (1) ב): the server alone writes an order's PDF (public.order_pdf_store),
    // and the customer downloads it from the order's link (public.order_public_pdf)
    "src/features/orders/pdf-store-server.ts",
    "src/features/orders/pdf-public-server.ts",
    // CAP-11 (owner, 4 November 2026, answer (126) א): the Meta Lead Ads webhook and its sweep
    "src/features/meta-leads/webhook-server.ts",
    // CAP-13 (owner, 23 December 2026, answer (818) א): the Google Ads lead form webhook (public.google_lead_key, a read,
    // then public.google_lead_submit after the body's key matched) and the TikTok webhook and its sweep
    "src/features/google-ads-leads/webhook-server.ts",
    "src/features/tiktok-leads/webhook-server.ts",
    "src/features/tiktok-leads/test-server.ts",
    // WA-03 (owner (523) א, wave 3 use (2)): the WhatsApp Cloud webhook (public.whatsapp_inbound), after its signature is checked
    "src/features/whatsapp/cloud/webhook-server.ts",
    // CAP-14 / EML-03 / EML-04 (owner (524) ב, wave 3 use (2)): the inbound email webhook (public.email_inbound), after its signature is checked
    "src/features/inbound-email/webhook-server.ts",
    // SMS-05 (owner (318) א, wave 3 use (2)): InforU's delivery reports and replies (public.sms_delivery_status,
    // public.sms_inbound_reply), after the secret in the path is checked
    "src/features/inforu-callbacks/webhook-server.ts",
    // LNK-04 (wave 3 use (2)): the payment provider's webhook (public.payment_link_webhook), after its signature is checked
    "src/features/payment-links/webhook-server.ts",
    // BIL-03 (owner (419) א, wave 3 use (2)): Mexuz's billing provider's webhook (public.billing_webhook), after its signature
    // is checked
    "src/features/subscription-billing/webhook-server.ts",
    // SUB-06/07 (owner (780) א): the clearing provider's recurring-charge webhook (public.recurring_charge_webhook), after its
    // signature is checked
    "src/features/recurring-charge/webhook-server.ts",
    // INT-01 (owner, 10 November 2026, answer (227) ב): "test connection" with the stored token
    // (public.integration_test_claim, public.integration_test_finish), after the owner's or admin's session was checked
    "src/features/integrations/test-server.ts",
    // DOC-06 (owner (481) ב, 23 November 2026): Morning's "בדיקת חיבור" with the stored key
    // (public.invoice_provider_test_claim, public.invoice_provider_test_finish), after the owner's or admin's session was checked
    "src/features/invoicing/test-server.ts",
    // ADM-01 (owner, 26 October 2026, answer (ב)): the public subprocessors page (public.subprocessors_public_page)
    "src/features/legal/subprocessors-public-server.ts",
    // ADM-06 (owner (618) ב, (620) א, 2 December 2026): the industry pages read the published kits
    // (public.industry_kits_public)
    "src/features/landing/industries-public-server.ts",
    // OPS-02 (owner, 2 November 2026, answers (40) ב, (42) ד): the secret-link pages' shared per-sender limit of "not found"
    // answers (public.public_sender_check, public.public_sender_miss)
    "src/lib/public-sender-server.ts",
    // OPS-04 (owner, 26 October 2026, wave 3 use (1)): the background job worker woken by the database with the shared
    // secret (public.claim_jobs, public.finish_job, public.job_message_may_send)
    "src/features/jobs/run-server.ts",
    // PRK-02 (owner, 26 October 2026, wave 3 use (3)): the public privacy-request page (public.privacy_request_page) and its
    // form (public.privacy_request_submit)
    "src/features/privacy-requests/public-server.ts",
    // LND-13 (owner, 13 October 2026): the landing page's "notify me" for a coming-soon plan (public.landing_waitlist_submit)
    "src/features/landing/waitlist-server.ts",
    // LND-13's sender (owner (491) א): the unsubscribe link of the landing waitlist's one email (public.landing_waitlist_stop)
    "src/features/landing/waitlist-stop-server.ts",
    // LND-14 (owner (388) א, 16 November 2026): the landing page's counters, a visit, a sign-up press and a sign-up
    // (public.landing_event; counts only, keyed IP hash scope landing, no cookie or visitor id)
    "src/features/landing/measure-server.ts",
    // SGN-02 (owner, 9 November 2026, answer (191) א): the customer's page of a document for signature
    // (public.signature_public, public.signature_public_sign) and the server's write of its signed PDF
    // (public.signature_pdf_public, signature_pdf_public_store, signature_pdf_store)
    "src/features/signatures/public-server.ts",
    "src/features/signatures/pdf-server.ts",
    // API-02 / API-03 / API-05 (owner (633) א, (634) א, (635) א, 2 December 2026): the public REST API (public.api_list,
    // api_get, api_create, api_update, api_delete, api_upsert), with the SHA-256 of the presented key only
    "src/features/public-api/server.ts",
    // USR-13 (owner, 13 November 2026, answers (364) א and (370) א): the sign-in lockout (public.login_guard), keyed
    // hashes of the typed address and the sender only, called from the sign-in action
    "src/features/auth/login-guard-server.ts",
  ],
};

const serviceKeyPattern = {
  regex: "(^@/lib/supabase/service$|/supabase/service$)",
  message: "The service-role key is only for the uses listed in CLAUDE.md (hard rule 5). Ask the owner before adding one.",
};

// IMP-04 review 1 (owner (160) א): only the background job worker makes the person's token source and client. Pages and
// actions may import backgroundJobsReady (and TokenRefused / the types) from that module, nothing that signs.
const BACKGROUND_WORKER = "src/features/jobs/run-server.ts";
const tokenSourcePattern = {
  regex: "(^@/features/background/user-token$|/user-token$)",
  importNames: ["createBackgroundTokenSource", "createUserClient"],
  message: "Only the background job worker (src/features/jobs/run-server.ts) makes the person's token source and client (IMP-04, owner (160) א).",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: [JWT_SECRET_SIGNER, AUTH_FORWARDER, TURNSTILE_VERIFIER, INFORU_ADAPTER, RESEND_ADAPTER, BILLING_PROVIDER_READER, ANTHROPIC_ADAPTER, WHATSAPP_WEBHOOK, INBOUND_EMAIL_SELECT, TIKTOK_WEBHOOK, GOOGLE_LEADS_SWITCH],
    rules: {
      "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors],
    },
  },
  {
    files: [INFORU_ADAPTER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [RESEND_ADAPTER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [ANTHROPIC_ADAPTER],
    rules: { "no-restricted-syntax": ["error", ...readAndDesignSelectors, ...secretReaderSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  // RVW-208: each secret's one reader keeps every other rule
  {
    files: [WHATSAPP_WEBHOOK],
    rules: { "no-restricted-syntax": ["error", ...readAndDesignSelectors, ...anthropicKeySelectors, ...inboundEmailSecretSelectors, ...tiktokSecretSelectors, ...googleSwitchSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [TIKTOK_WEBHOOK],
    rules: { "no-restricted-syntax": ["error", ...readAndDesignSelectors, ...anthropicKeySelectors, ...whatsappSecretSelectors, ...inboundEmailSecretSelectors, ...googleSwitchSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [GOOGLE_LEADS_SWITCH],
    rules: { "no-restricted-syntax": ["error", ...readAndDesignSelectors, ...anthropicKeySelectors, ...whatsappSecretSelectors, ...inboundEmailSecretSelectors, ...tiktokSecretSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [INBOUND_EMAIL_SELECT],
    rules: { "no-restricted-syntax": ["error", ...readAndDesignSelectors, ...anthropicKeySelectors, ...whatsappSecretSelectors, ...tiktokSecretSelectors, ...googleSwitchSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [BILLING_PROVIDER_READER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  // the payment-method signer keeps every other rule of the main block (owner (464) ב)
  {
    files: [BILLING_METHOD_SIGNER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors] },
  },
  // the readers of the shared server secret keep every other rule of the main block
  {
    files: PUSH_SECRET_READERS,
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...signingSecretSelectors] },
  },
  // the signer, the forwarder and the Turnstile check keep every other rule of the block above
  {
    files: [JWT_SECRET_SIGNER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...secretKeySelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [AUTH_FORWARDER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...turnstileSecretSelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  {
    files: [TURNSTILE_VERIFIER],
    rules: { "no-restricted-syntax": ["error", ...baseSelectors, ...jwtSecretSelectors, ...secretKeySelectors, ...inforuKeySelectors, ...resendKeySelectors, ...billingKeySelectors, ...pushSecretSelectors, ...signingSecretSelectors] },
  },
  // FXC-08 (the service key), IMP-04 (the person's token) and FXS-12 (the sign-in forwarder): one rule, so the allow-lists
  // are judged together
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    ignores: [...serviceKeyAllowList.ignores, AUTH_ACTIONS],
    rules: { "no-restricted-imports": ["error", { patterns: [serviceKeyPattern, tokenSourcePattern, authForwarderPattern] }] },
  },
  // the auth actions may use the forwarder, nothing else of the lists
  {
    files: [AUTH_ACTIONS],
    rules: { "no-restricted-imports": ["error", { patterns: [serviceKeyPattern, tokenSourcePattern] }] },
  },
  // the service key's allowed files still may not make the person's token, but for the worker itself
  {
    files: serviceKeyAllowList.ignores.filter((file) => file !== BACKGROUND_WORKER),
    rules: { "no-restricted-imports": ["error", { patterns: [tokenSourcePattern, authForwarderPattern] }] },
  },
  {
    files: [BACKGROUND_WORKER],
    rules: { "no-restricted-imports": ["error", { patterns: [authForwarderPattern] }] },
  },
  // OPS-06: server code logs only through the structured logger (src/lib/log.ts). A browser file that must write to the
  // browser's console says so with an eslint-disable comment and its reason.
  {
    files: ["src/**/*.ts", "src/**/*.tsx", "src/**/*.js", "src/**/*.mjs"],
    ignores: ["src/lib/log.ts"],
    rules: {
      "no-console": "error",
      "no-restricted-globals": ["error", { name: "console", message: "Log through src/lib/log.ts (OPS-06)." }],
      "no-restricted-properties": [
        "error",
        { object: "process", property: "stdout", message: "Log through src/lib/log.ts (OPS-06)." },
        { object: "process", property: "stderr", message: "Log through src/lib/log.ts (OPS-06)." },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Third-party Claude Code skills, not app code.
    ".claude/**",
  ]),
]);

export default eslintConfig;
