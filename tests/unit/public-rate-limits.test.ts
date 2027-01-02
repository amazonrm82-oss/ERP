import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isPublicPath, PUBLIC_PATTERNS, PUBLIC_PREFIXES } from "@/lib/supabase/proxy";
import { RATE_LIMIT_RETRY_SECONDS, RATE_LIMITED_TEXT, rateLimitedJson, rateLimitedText } from "@/lib/public-rate-limit";

// OPS-02: the inventory of every path a visitor reaches without a session (src/lib/supabase/proxy.ts, isPublicPath), and
// what limits it. A new public page or route fails the first test until it is added here with its limit named. The limits
// live in the database (each public function counts per link and/or per sender with the FXS-11 keyed IP hash), so they
// hold across every server instance; a route only maps the "rate limited" answer to the shared reply of
// src/lib/public-rate-limit.ts.

type Guard =
  /** a service_role definer function limits it in the database (functions named) */
  | "database"
  /** a shared secret in the Authorization header; only the database calls it */
  | "secret"
  /** Supabase Auth's own limits (sign-in, sign-up, e-mail sends, code checks) */
  | "supabase-auth"
  /** the same static text for everyone, from code only; nothing per visitor is read */
  | "static"
  /**
   * no limit on purpose: it answers a constant and reads nothing. The functions it names are called with the anon key, take no
   * argument, read no table and answer a constant (checked by the test; tests/db/289 pins the body and grants)
   */
  | "constant"
  /**
   * LND-13 (owner, 11 November 2026): a read of public fields with the anon key, no argument and no visitor input, through an
   * hour-long unstable_cache; the functions are granted to anon (test 01 names them; tests/db/344 pins the body and grants)
   */
  | "anon-cached";

type Entry = {
  guard: Guard;
  /** the public SQL functions its page or route calls through `.rpc("<name>"` (database and constant guards only; checked by the test) */
  functions?: string[];
  /** the limit as it stands, in words (window, per link / per sender / in total, before or after the token lookup) */
  limit: string;
  /** what the visitor gets when refused */
  refusal: string;
  /**
   * OPS-02 (owner (40) ב, (42) ד): "first" = the page or route checks the secret-link pages' shared per-sender limit
   * (public.public_sender_check: 120 "not found" answers per sender in 10 minutes across them) before anything that reads its
   * token, and records a miss after a "not found" (public.public_sender_miss); else why it is left out (database guard only;
   * checked by the test)
   */
  sender?: "first" | { leftOut: string };
  /**
   * LND-14 (owner (388) א): the page also counts a visit with the service key, only through this file, which may call only
   * public.landing_event (checked by the test). The page's own guard is judged without it.
   */
  measure?: string;
};

const PAGE_TEXT = "page text RATE_LIMITED_PAGE_TEXT (HTTP 200: a page cannot answer 429)";
const JSON_429 = "429 JSON {ok:false, message: RATE_LIMITED_TEXT}, Retry-After 600";
const TEXT_429 = "429 text, Retry-After 600";
const SENDER = "OPS-02: first the shared limit of the secret-link pages: refused BEFORE the token lookup once the sender had 120 \"not found\" answers in 10 min across them (public_sender_check / public_sender_miss); found answers never count; ";
const OUT_42 = "(42) ד: published to everyone (lead form, widget, booking page; the business card by the lead's call), so only its own limits apply";
const API_LIMIT = "API-03 (owner (635) א), checked by public.api_rate_take in its own transaction BEFORE the action: a malformed or missing key answers 401 before the database; a sender (keyed IP hash scope api, IPv6 by its /64, one of 4,096 buckets kept) with 30 answers of 401 in 10 minutes gets 429 instead of another 401 for a key that is not valid, never for a valid key (lead's choice, 7 December 2026; D2); then per key 60 a minute (pro) / 300 (business) and per business 10,000 / 100,000 a business day (max_api_requests_per_minute / _per_day; app.api_rate_minutes, app.api_rate_days), counted whatever the action answers; bodies over 64 KB refused (413) before they are read";
const API_REFUSAL = "429 JSON {error: {code: rate_limited}} with Retry-After (seconds to the next minute or business day) and X-RateLimit-* headers; 401 / 403 / 413";
const API_LEFT_OUT = "server-to-server with a business's API key; the key is the secret and each key and business has its own limits";
const PREVIEW = "a listed preview bot (src/lib/preview-bots.ts) gets only link_preview_public: 300/min in total, 120 per sender across all links and 30 per sender and link in 10 min, counted BEFORE the lookup (not found included); refused = the generic preview";

export const PUBLIC_ENTRY_POINTS: Record<string, Entry> = {
  "/": {
    guard: "anon-cached",
    functions: ["plans_public"],
    limit:
      "no visitor input: the price list (LND-13) is one cached read for everyone, an hour in unstable_cache (tag plans-public, expired by the platform's plan actions); a failed read is not cached and backs off a minute; the rest of the page is code (its two forms post to /api/forms/contact and /api/forms/plan-notify)",
    refusal: "the price section without prices",
    measure: "src/features/landing/measure-server.ts",
  },
  // LND-14 (owner (388) א): the landing page's sign-up link counts the press, then 303 to /signup
  "/go/signup": {
    guard: "database",
    functions: ["landing_event"],
    limit:
      "counts only, never refused: 10 presses per sender in 10 min are counted (keyed IP hash scope landing, only a bucket number kept), more are silently not counted; prefetches and preview bots are not counted",
    refusal: "none: always 303 to /signup",
    sender: { leftOut: "LND-14: a published link with no token to look up; it reads nothing and answers the same redirect to everyone" },
  },
  "/login": {
    guard: "supabase-auth",
    limit:
      "Supabase Auth sign-in limits per IP (the server forwards X-Forwarded-For); and USR-13's lockout before the Auth call (public.login_guard through src/features/auth/login-guard-server.ts): 5 failed sign-ins per address in 15 min, or 20 per sender (keyed IP hash scope login) across addresses, lock for 15 min",
    refusal: "form message (errors.ts over_request_rate_limit); a lockout answers exactly the wrong-password message",
  },
  "/signup": { guard: "supabase-auth", limit: "Supabase Auth sign-up and e-mail send limits", refusal: "form message (over_email_send_rate_limit)" },
  "/forgot-password": { guard: "supabase-auth", limit: "Supabase Auth e-mail send limit per user address (FXS-12 forwarding)", refusal: "none shown: the same 'sent' answer for every outcome (owner (393) א), one redacted log line" },
  "/auth/callback": { guard: "supabase-auth", limit: "Supabase Auth code / OTP verification limits", refusal: "redirect to /login with an error" },
  "/help": { guard: "static", limit: "help center from code", refusal: "none" },
  "/help/[slug]": { guard: "static", limit: "help center from code", refusal: "none" },
  // TRU-01: the public roadmap is a static list in the code; votes are cast inside the system
  // LND-20 v2: the list of every capability, from the landing catalog in the code
  "/features": { guard: "static", limit: "capability list from code (src/features/landing/catalog.ts)", refusal: "none" },
  // API-06: the developer documentation and its OpenAPI document, built from the API's own lists in code
  "/developers": { guard: "static", limit: "developer documentation from code (src/features/developers/openapi.ts)", refusal: "none" },
  "/developers/openapi.json": { guard: "static", limit: "the same OpenAPI document for everyone, from code, cached an hour", refusal: "none" },
  // issue 31 (1.3): the price list's own page, the same one cached read as "/" (its sign-up links go through /go/signup)
  "/pricing": {
    guard: "anon-cached",
    functions: ["plans_public"],
    limit: "no visitor input: the same cached price list read as the home page (LND-13, an hour in unstable_cache); a failed read is not cached and backs off a minute; its one form posts to /api/forms/plan-notify",
    refusal: "the price section without prices",
  },
  // WEB-01: the about page, texts from code
  "/about": { guard: "static", limit: "about page from code (src/features/landing/about.ts)", refusal: "none" },
  // VRT-02: the industry pages, from the kits in the code
  "/industries/clinic": {
    guard: "database",
    functions: ["industry_kits_public"],
    limit: "no visitor input; cached an hour (unstable_cache); the function answers 60 reads a minute in total; a failed read backs off a minute",
    refusal: "the code's kit (src/features/landing/industries.ts)",
    sender: { leftOut: "no token and no visitor input: one cached read for everyone, with its own total limit" },
  },
  "/industries/studio": {
    guard: "database",
    functions: ["industry_kits_public"],
    limit: "no visitor input; cached an hour (unstable_cache); the function answers 60 reads a minute in total; a failed read backs off a minute",
    refusal: "the code's kit (src/features/landing/industries.ts)",
    sender: { leftOut: "no token and no visitor input: one cached read for everyone, with its own total limit" },
  },
  // WEB-07: the blog and guides, from the Markdown of docs/blog/ compiled into the code
  "/blog": { guard: "static", limit: "blog index from code (src/features/blog/content.generated.ts)", refusal: "none" },
  "/blog/[slug]": { guard: "static", limit: "blog post from code (src/features/blog/content.generated.ts)", refusal: "none" },
  "/help/roadmap": { guard: "static", limit: "roadmap from code (src/features/roadmap/public-items.ts)", refusal: "none" },
  "/legal/[doc]": { guard: "static", limit: "legal texts from code", refusal: "none" },
  "/legal/subprocessors": {
    guard: "database",
    functions: ["subprocessors_public_page"],
    limit: "no visitor input; cached an hour (unstable_cache); the function answers 60 reads a minute in total; a failed read backs off a minute",
    refusal: "the static list of the legal version",
    sender: { leftOut: "no token and no visitor input: one cached read for everyone, with its own total limit" },
  },
  "/f/embed.js": { guard: "static", limit: "the same script for everyone, cached a day by browsers and CDNs", refusal: "none" },
  "/f/[token]": {
    guard: "database",
    functions: ["intake_form", "link_preview_public", "public_form_captcha_needed"],
    limit: "300 views per sender per form in 10 min (app.form_view_limit, app.form_view_counts), counted after the token lookup; CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) Turnstile is drawn; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/f/[token]/qr": { guard: "database", functions: ["intake_form"], limit: "the form page's view limit (shared counter)", refusal: PAGE_TEXT, sender: { leftOut: OUT_42 } },
  "/api/forms/[token]": {
    guard: "database",
    functions: ["intake_form", "intake_submit", "public_form_captcha_needed"],
    limit: "10 per sender per form in 10 min and 500 per form an hour (spam and too-large bodies counted), after the token lookup; CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) a send needs a valid Turnstile token (passes while Cloudflare cannot be asked; a refused send counted as spam)",
    refusal: JSON_429 + " (CORS headers kept)",
    sender: { leftOut: OUT_42 },
  },
  // LND-20 v2 (8): Turnstile (action contact), then the same intake code and limits as /api/forms/[token] for Mexuz's own form
  "/api/forms/contact": {
    guard: "database",
    functions: ["intake_form", "intake_submit"],
    limit: "Turnstile first (action contact; passes while Cloudflare cannot be asked, owner (340) ב), then the intake form's own: 10 per sender per form in 10 min and 500 per form an hour",
    refusal: JSON_429,
    sender: { leftOut: "LND-20 v2: the landing page's own lead form, published to everyone like the lead form ((42) ד), so only its own limits apply" },
  },
  // LND-13 (owner, 13 October 2026): the anonymous "notify me" for a coming-soon plan
  "/api/forms/plan-notify": {
    guard: "database",
    functions: ["landing_waitlist_submit"],
    limit: "5 tries per sender in 10 min (keyed IP hash scope waitlist, only a bucket number kept); the honeypot answers before the database",
    refusal: JSON_429,
    sender: { leftOut: "LND-13: a published landing-page form with no token to look up, so only its own limit applies" },
  },
  "/api/in/[token]": {
    guard: "database",
    functions: ["intake_submit"],
    limit: "intake_submit's limits (webhook kind)",
    refusal: JSON_429,
    sender: { leftOut: "(43) א: server-to-server webhook (Zapier, Make, plugins): their servers post for many businesses from shared addresses; the token is a secret" },
  },
  "/f/book/[token]": {
    guard: "database",
    functions: ["booking_page_public", "link_preview_public"],
    limit: "60 views per sender per page in 10 min, after the lookup; views never close a page; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/booking/[token]": {
    guard: "database",
    functions: ["booking_submit"],
    limit: "5 per sender per page in 10 min (spam and invalid times included); 200 real races in an hour close the page for an hour",
    refusal: JSON_429 + "; closed page: 429 with its own message and Retry-After 3600",
    sender: { leftOut: OUT_42 },
  },
  "/f/book/manage/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "booking_manage_public", "link_preview_public"],
    limit: SENDER + "the booking page's view counter (60 per sender in 10 min); " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/booking/manage/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "booking_manage_cancel", "booking_manage_change", "booking_manage_confirm"],
    limit: SENDER + "app.booking_manage_begin: 5 per sender per page in 10 min, shared with bookings; the page closure applies",
    refusal: JSON_429 + "; closed page: Retry-After 3600",
    sender: "first",
  },
  "/f/card/[token]": {
    guard: "database",
    functions: ["business_card_public", "link_preview_public", "public_form_captcha_needed"],
    limit: "60 views per sender per card in 10 min, after the lookup; CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) Turnstile is drawn; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/card/[token]": {
    guard: "database",
    functions: ["business_card_submit", "public_form_captcha_needed"],
    limit: "business_card_submit goes through intake_submit in the database: its limits on the card's own form (sender scoped per card); CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) a send needs a valid Turnstile token (passes while Cloudflare cannot be asked; a refused send counted as spam)",
    refusal: JSON_429,
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/card/[token]/vcard": {
    guard: "database",
    functions: ["business_card_public"],
    limit: "a view of the card (same counter)",
    refusal: TEXT_429,
    sender: { leftOut: OUT_42 },
  },
  // BIZ-01 (owner, 11 November 2026, answer (271) ב): the business page, published to everyone like the card
  "/f/biz/[token]": {
    guard: "database",
    functions: ["business_page_public", "link_preview_public", "public_form_captcha_needed"],
    limit: "60 views per sender per page (keyed IP hash, scope bizpage, re-scoped per page) in 10 min, after the lookup; no page-wide cap (like the card and the widget); CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) Turnstile is drawn; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/biz/[token]": {
    guard: "database",
    functions: ["business_page_submit", "public_form_captcha_needed"],
    limit: "business_page_submit goes through intake_submit in the database: its limits on the page's own form (sender scoped per page); CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) a send needs a valid Turnstile token (passes while Cloudflare cannot be asked; a refused send counted as spam)",
    refusal: JSON_429,
    sender: { leftOut: OUT_42 },
  },
  // CMP-06 (owner (1139) ב), under BIZ-01's conditions
  "/f/lp/[token]": {
    guard: "database",
    functions: ["landing_page_public", "link_preview_public", "public_form_captcha_needed"],
    limit: "60 views per sender per page (keyed IP hash, scope lpage, re-scoped per page) in 10 min, after the lookup; no page-wide cap (like the business page); CAP-12 (owner (1155) א): during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) Turnstile is drawn; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/lp/[token]": {
    guard: "database",
    functions: ["landing_page_submit", "public_form_captcha_needed"],
    limit: "landing_page_submit goes through intake_submit in the database: its limits on the page's own form (sender scoped per page); CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) a send needs a valid Turnstile token (passes while Cloudflare cannot be asked; a refused send counted as spam)",
    refusal: JSON_429,
    sender: { leftOut: OUT_42 },
  },
  "/f/widget/[token]": {
    guard: "database",
    functions: ["site_widget_public", "public_form_captcha_needed"],
    limit: "60 views per sender per widget in 10 min, after the lookup; CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) Turnstile is drawn",
    refusal: PAGE_TEXT,
    sender: { leftOut: OUT_42 },
  },
  "/f/w/[file]": {
    guard: "database",
    functions: ["site_widget_public"],
    limit: "not counted per visitor on purpose (the same script for everyone): cached 5 min by browsers and CDNs (not found 1 min)",
    refusal: "none",
    sender: { leftOut: OUT_42 },
  },
  "/api/forms/widget/[token]": {
    guard: "database",
    functions: ["site_widget_submit", "public_form_captcha_needed"],
    limit: "site_widget_submit goes through intake_submit in the database: its limits on the widget's own form (sender scoped per widget); CAP-12: during a flood (public_form_captcha_needed: 5 by the sender or 50 on the form in 10 min) a send needs a valid Turnstile token (passes while Cloudflare cannot be asked; a refused send counted as spam)",
    refusal: JSON_429,
    sender: { leftOut: OUT_42 },
  },
  "/f/quote/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "quote_public", "quote_public_version", "link_preview_public"],
    limit: SENDER + "120 views per link and (owner (41) ב) 60 per sender in 10 min (x-crm-sender, scope quote, app.quote_link_view_counts), after the lookup; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/quote/[token]/decide": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "quote_public_answer", "quote_signed_pdf_public", "quote_signed_pdf_public_store"],
    limit: SENDER + "10 tries per link in 10 min plus the link's 120-view window; the signed PDF only once after an acceptance",
    refusal: JSON_429 + " (with status)",
    sender: "first",
  },
  "/api/forms/quote/[token]/question": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "quote_public_question"],
    limit: SENDER + "the link's 120 in 10 min, 20 per link a day, 5 per sender in 10 min",
    refusal: "429 JSON with the question's own message (the window may be a day), Retry-After 600",
    sender: "first",
  },
  "/api/forms/quote/[token]/pdf": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "quote_public_pdf"],
    limit: SENDER + "the link's 120-view window plus 20 downloads per sender in 10 min",
    refusal: TEXT_429,
    sender: "first",
  },
  "/f/order/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "order_public", "link_preview_public"],
    limit: SENDER + "120 views per link and 60 per sender in 10 min, after the lookup; " + PREVIEW,
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/order/[token]/decide": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "order_public_decide"],
    limit: SENDER + "10 tries per link in 10 min plus the link's 120-view window",
    refusal: JSON_429 + " (with status)",
    sender: "first",
  },
  "/api/forms/order/[token]/pdf": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "order_public_pdf"],
    limit: SENDER + "the link's 120-view window plus 20 downloads per sender in 10 min",
    refusal: TEXT_429,
    sender: "first",
  },
  "/f/statement/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "statement_public"],
    limit: SENDER + "120 views per link and 60 per sender in 10 min, after the lookup; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/statement/[token]/pdf": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "statement_public"],
    limit: SENDER + "a view of the statement (same counters)",
    refusal: TEXT_429,
    sender: "first",
  },
  // DOC-15 (owner (414) א)
  "/f/doc/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "document_public"],
    limit: SENDER + "120 views per link and 60 per sender (keyed IP hash, scope document, re-scoped per link) in 10 min, after the lookup, shared with the file route; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // PTL-02..PTL-04 (owner (904) ב)
  "/f/portal/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "portal_public"],
    limit: SENDER + "120 views per link and 60 per sender (keyed IP hash, scope portal, re-scoped per link) in 10 min, after the lookup, shared with the opener; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // PRJ-07 (owner (906) ב)
  "/f/project/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "project_status_public"],
    limit: SENDER + "120 views per link and 60 per sender (keyed IP hash, scope project, re-scoped per link) in 10 min, after the lookup; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // TKT-02 portal tickets (owner, 31 December 2026): the customer opens a support ticket from the portal
  "/api/forms/portal/[token]/ticket": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "portal_ticket_submit"],
    limit: SENDER + "a view of the portal (the page's counters: 120 per link, 60 per sender in 10 min, after the lookup), then 5 tickets per portal link in 10 min and 20 a day; honeypot answered like a success",
    refusal: JSON_429,
    sender: "first",
  },
  "/f/portal/[token]/go/[ref]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "portal_open"],
    limit: SENDER + "a view of the portal (the page's counters); a preview bot or a prefetch reads nothing (204)",
    refusal: TEXT_429,
    sender: "first",
  },
  "/api/forms/doc/[token]/file": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "document_public_file"],
    limit: SENDER + "a view of the document (the page's counters)",
    refusal: TEXT_429,
    sender: "first",
  },
  // ADS-06 (owner (790) א)
  "/f/ads/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "ad_report_public"],
    limit: SENDER + "120 views per link and 60 per sender (keyed IP hash, scope ads, re-scoped per link) in 10 min, after the lookup; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // CHN-02 (as ADS-06; an approved report only)
  "/f/agency/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "agency_report_public"],
    limit: SENDER + "120 views per report and 60 per sender (keyed IP hash, scope agency, re-scoped per report) in 10 min, after the lookup; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // CNS-09 / CNS-10 (owner's answer (225) א)
  "/f/prefs/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "consent_preferences_public"],
    limit: SENDER + "120 calls per link and 60 per sender (keyed IP hash, scope preferences, re-scoped per link) in 10 min, after the lookup, shared with the unsubscribe page and both writes; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/f/unsub/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "consent_preferences_public"],
    limit: SENDER + "a call of the preferences link (same counters); opening it changes nothing",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/prefs/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "consent_preferences_submit"],
    limit: SENDER + "a call of the preferences link (same counters)",
    refusal: JSON_429 + " (with status)",
    sender: "first",
  },
  "/api/forms/unsub/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "consent_preferences_submit"],
    limit: SENDER + "a call of the preferences link (same counters); RFC 8058 one-click posts get plain text",
    refusal: JSON_429 + " (with status), or " + TEXT_429 + " for a one-click post",
    sender: "first",
  },
  // SGN-02 (owner (191) א): the quote page's limits
  "/f/sign/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "signature_public"],
    limit: SENDER + "120 views per link and 60 per sender (scope signature) in 10 min, after the lookup; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/sign/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "signature_public_sign", "signature_pdf_public", "signature_pdf_public_store"],
    limit: SENDER + "the link's 120-view window plus 10 signing tries per link in 10 min, after the lookup; the signed PDF is written once after a signature",
    refusal: JSON_429 + " (with status)",
    sender: "first",
  },
  // (223) ב: the customer's signed PDF, after signing
  "/api/forms/sign/[token]/pdf": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "signature_public_pdf"],
    limit: SENDER + "20 downloads per sender (scope signature) plus the link's 120-view window in 10 min, after the lookup; only the link it was signed with",
    refusal: TEXT_429,
    sender: "first",
  },
  // LIB-02 (owner, 11 November 2026): a library item sent by a tracked link
  "/f/lib/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "library_link_public"],
    limit: SENDER + "120 calls per link and 60 per sender (keyed IP hash, scope library, re-scoped per link) in 10 min, after the lookup, shared with the file route; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  // owner (293) ב: a link item's site only through BIZ-03's page before it, from the stored link
  "/f/lib/[token]/go": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "library_link_public_link"],
    limit: SENDER + "a call of the link (the page's counters: 120 per link and 60 per sender in 10 min, after the lookup; not a view)",
    refusal: TEXT_429,
    sender: "first",
  },
  // BIZ-05 (owner, 11 November 2026, answer (271) ב): the form that fills an existing record, by a personal link
  "/f/fill/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "prefill_public"],
    limit: SENDER + "120 calls per link and 60 per sender (keyed IP hash, scope prefill, re-scoped per link) in 10 min, after the lookup, shared with the submit route; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/fill/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "prefill_public_submit"],
    limit: SENDER + "the page's call counters (120 per link, 60 per sender) plus 10 submissions per link in 10 min; one submission per link",
    refusal: JSON_429,
    sender: "first",
  },
  // RET-03 follow-up (owner's answer (923) א): the customer's answer to the NPS survey, by a personal link
  "/f/nps/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "nps_public"],
    limit: SENDER + "120 calls per link and 60 per sender (keyed IP hash, scope nps, re-scoped per link, 1,024 buckets) in 10 min, after the lookup, shared with the submit route; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/nps/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "nps_public_submit"],
    limit: SENDER + "the page's call counters (120 per link, 60 per sender in 10 min, after the lookup); one answer per link",
    refusal: JSON_429,
    sender: "first",
  },
  // TKT-05 (owner's answer (1031) א): the customer's answer to a closed ticket's satisfaction survey, by a personal link
  "/f/csat/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "ticket_survey_public"],
    limit: SENDER + "120 calls per link and 60 per sender (keyed IP hash, scope csat, re-scoped per link, 1,024 buckets) in 10 min, after the lookup, shared with the submit route; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/csat/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "ticket_survey_public_submit"],
    limit: SENDER + "the page's call counters (120 per link, 60 per sender in 10 min, after the lookup); one answer per link",
    refusal: JSON_429,
    sender: "first",
  },
  // USR-11 / WAB-03 (owner (377) ב, 15 November 2026): the daily summary's one-click stop link
  "/f/digest-stop/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "digest_stop"],
    limit: SENDER + "60 calls per sender (keyed IP hash, scope digest) across every stop link, then 30 per link, in 10 min; opening it changes nothing; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/digest-stop/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "digest_stop"],
    limit: SENDER + "a call of the stop link (same counters); stops once; RFC 8058 one-click posts get plain text",
    refusal: JSON_429 + ", or " + TEXT_429 + " for a one-click post",
    sender: "first",
  },
  // LND-13's sender (owner (491) א): the unsubscribe link of the landing waitlist's one email
  "/f/waitlist-stop/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "landing_waitlist_stop"],
    limit: SENDER + "60 calls per sender (keyed IP hash, scope waitlist) across every stop link, then 30 per link, in 10 min; opening it changes nothing; a preview bot gets a generic page and no read",
    refusal: PAGE_TEXT,
    sender: "first",
  },
  "/api/forms/waitlist-stop/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "landing_waitlist_stop"],
    limit: SENDER + "a call of the stop link (same counters); removes once; RFC 8058 one-click posts get plain text",
    refusal: JSON_429 + ", or " + TEXT_429 + " for a one-click post",
    sender: "first",
  },
  "/api/forms/lib/[token]/file": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "library_link_public_file"],
    limit: SENDER + "a call of the link (same counters; not a view); the file through a 60-second signed link",
    refusal: TEXT_429,
    sender: "first",
  },
  "/f/privacy/[token]": {
    guard: "database",
    functions: ["privacy_request_page"],
    limit: "60 per sender (keyed IP hash, scope privacy, IPv6 by its /64, re-scoped per business, 1,024 buckets, no hash kept), then 300 per link, in 10 min, after the lookup",
    refusal: PAGE_TEXT,
    sender: { leftOut: "PRK-02: published by the business in its privacy notice for anyone to use (like the lead form, (42) ד), so only its own limits apply" },
  },
  "/api/forms/privacy/[token]": {
    guard: "database",
    functions: ["privacy_request_submit"],
    limit: "3 tries per sender in 10 min and 10 a day (honeypot hits included, never stored), then 50 stored requests per link a day, after the lookup",
    refusal: JSON_429,
    sender: { leftOut: "PRK-02: published by the business in its privacy notice for anyone to use (like the lead form, (42) ד), so only its own limits apply" },
  },
  "/f/q/[token]": {
    guard: "database",
    functions: ["qr_scan"],
    limit: "a counter only (owner: no IP, device or visitor id): 60 counted scans per code a minute, more still redirect uncounted",
    refusal: "none (redirect or the page before an external link)",
    sender: { leftOut: "(43) א: scans are a counter only by the owner's rule (BIZ-03, 13 October 2026): no IP, device or visitor id, so no sender is counted" },
  },
  "/api/calendar-feed/[file]": {
    guard: "database",
    functions: ["calendar_feed_events"],
    limit: "60 fetches per feed in 10 min, after the lookup",
    refusal: TEXT_429,
    sender: { leftOut: "(43) א: fetched by calendar servers (Google, Apple, Outlook) that poll many people's feeds from shared addresses; the token is a secret" },
  },
  "/api/push/dispatch": { guard: "secret", limit: "Bearer PUSH_DISPATCH_SECRET (timing-safe); woken by pg_cron every minute", refusal: "401" },
  "/api/files/cleanup": { guard: "secret", limit: "Bearer PUSH_DISPATCH_SECRET (timing-safe); woken nightly by pg_cron", refusal: "401" },
  "/api/health": {
    guard: "constant",
    functions: ["health_check"],
    limit: "no limit: answers a constant, reads nothing (OPS-05, owner (72) ב: the anon key calls public.health_check(), which answers true and reads no table; the reply is only {ok} with no-store)",
    refusal: "none (503 {ok:false} when the database does not answer true within 3 s)",
  },
  "/status": {
    guard: "constant",
    functions: ["health_check"],
    limit:
      "no limit: answers a constant, reads nothing (WEB-06, owner (499) א: the same anon call of public.health_check() as /api/health; a good answer is cached a minute for everyone in unstable_cache, a failure is never cached there and is held 15 s per server instance; no visitor input, no history)",
    refusal: "none (the page says \"יש תקלה כרגע\" when the database does not answer true within 3 s)",
  },
  "/api/jobs/run": { guard: "secret", limit: "Bearer PUSH_DISPATCH_SECRET (timing-safe); woken by pg_cron every minute while jobs are due", refusal: "401" },
  "/api/meta/leads": {
    guard: "database",
    functions: ["meta_lead_receive", "meta_lead_claim", "meta_lead_finish"],
    limit:
      "CAP-11: POST refused (401) BEFORE the database unless X-Hub-Signature-256 is the HMAC of the raw body with META_APP_SECRET (timing-safe), bodies over 256 KB refused (413); then 100 lead ids a request and 1,000 new ones per connection an hour (app.meta_lead_receive_counts), a lead id taken once per business; intake_submit's 500 per form an hour; GET answers only the challenge against META_VERIFY_TOKEN and reads nothing",
    refusal: JSON_429 + " (Meta sends it again; what was taken is not taken twice); 401 / 403 / 413 / 503",
    sender: { leftOut: "(43) א: server-to-server from Meta's servers, which post for many businesses from shared addresses; the signature is the secret" },
  },
  "/api/whatsapp/webhook": {
    guard: "database",
    functions: ["whatsapp_inbound_rate_take", "whatsapp_inbound"],
    limit:
      "WA-03: POST refused (401) BEFORE the database unless X-Hub-Signature-256 is the HMAC of the raw body with WHATSAPP_APP_SECRET (timing-safe), bodies over 256 KB refused (413), at most 500 messages and statuses a post; then 6,000 items a minute in total and 600 per business (app.whatsapp_inbound_counts, taken by whatsapp_inbound_rate_take in its own short call first), a message id taken once per business; intake_submit's 500 per form an hour for new numbers; GET answers only the challenge against WHATSAPP_VERIFY_TOKEN and reads nothing",
    refusal: JSON_429 + " (Meta sends it again; what was stored is not stored twice); 400 / 401 / 403 / 413 / 503",
    sender: { leftOut: "(43) א: server-to-server from Meta's servers, which post for many businesses from shared addresses; the signature is the secret" },
  },
  "/api/sms/inforu/status/[secret]": {
    guard: "database",
    functions: ["sms_delivery_status"],
    limit:
      "SMS-05: POST or GET (SMS-05c; a GET reads only the query) refused (404) BEFORE the body is read unless the last path segment is INFORU_WEBHOOK_SECRET (timing-safe; InforU signs nothing), bodies over 256 KB refused (413), 500 items a post; one shape log line (field names only, never values); then 20,000 items a minute in total (app.sms_callback_counts); updates only public.messages of provider inforu still 'sent'; a report before the message row answers 503",
    refusal: "503 + Retry-After (InforU posts again; no 429 so it retries); 400 / 404 / 413",
    sender: { leftOut: "(43) א: server-to-server from InforU's servers; the path secret is the secret" },
  },
  "/api/sms/inforu/inbound/[secret]": {
    guard: "database",
    functions: ["sms_inbound_reply"],
    limit:
      "SMS-05: refused (404) BEFORE the body is read unless the last path segment is INFORU_WEBHOOK_SECRET (timing-safe), bodies over 256 KB refused (413), 50 replies a post; only an opt-out reply is judged; 5 per number in 10 minutes (app.sms_inbound_number_counts, buckets only), then 1,200 a minute in total (app.sms_callback_counts), then public.sms_inbound_optout's 600 a minute per business",
    refusal: "503 + Retry-After (InforU posts again; a repeated opt-out changes nothing); 400 / 404 / 413",
    sender: { leftOut: "(43) א: server-to-server from InforU's servers; the path secret is the secret" },
  },
  "/api/payments/[provider]/webhook": {
    guard: "database",
    functions: ["payment_link_webhook"],
    limit:
      "LNK-04: refused (401) BEFORE the database unless the provider adapter's verifyWebhook accepts the signature over the exact body (the fake: HMAC-SHA256 hex in x-fake-signature), bodies over 64 KB refused (413), a provider other than the deployment's answers 404; then 3,000 events a minute in total (app.payment_webhook_minutes), each provider event taken once (app.payment_webhook_events), only a pending link is paid",
    refusal: "503 + Retry-After (the provider sends it again; an event already taken is answered duplicate); 400 / 401 / 404 / 413",
    sender: { leftOut: "(43) א: server-to-server from the payment provider's servers; the signature is the secret" },
  },
  "/api/payments/[provider]/recurring-webhook": {
    guard: "database",
    functions: ["recurring_charge_webhook"],
    limit:
      "SUB-06/07 (owner (780) א): refused (401) BEFORE the database unless the provider adapter's verifyRecurringWebhook accepts the signature over the exact body (the fake: HMAC-SHA256 hex in x-fake-signature), bodies over 64 KB refused (413), a provider other than the deployment's answers 404, a card without our server's binding never reaches the database (503); then 3,000 events a minute in total (app.recurring_charge_webhook_minutes), each provider event taken once (app.recurring_charge_webhook_events)",
    refusal: "503 + Retry-After (the provider sends it again; an event already taken is answered duplicate); 400 / 401 / 404 / 413",
    sender: { leftOut: "(43) א: server-to-server from the payment provider's servers; the signature is the secret" },
  },
  "/api/email/inbound/[provider]": {
    guard: "database",
    functions: ["email_inbound_rate_take", "email_inbound"],
    limit:
      "CAP-14 / EML-03 / EML-04: a provider other than the deployment's INBOUND_EMAIL_PROVIDER answers 404 (unset = nothing runs), bodies over 1 MB refused (413), refused (401) BEFORE the body is parsed, logged or the database reached unless the adapter's signature over the exact body is valid (the fake: HMAC-SHA256 hex in x-fake-inbound-signature); at most 5 of our addresses an email; then 3,000 emails a minute in total and 120 per business (app.email_inbound_counts, taken by email_inbound_rate_take in its own short call first); a provider message id taken once per business and address; intake_submit's 500 per form an hour for the intake address",
    refusal: JSON_429 + " (the provider sends it again; what was stored is not stored twice); 400 / 401 / 404 / 413 / 503",
    sender: { leftOut: "(43) א: server-to-server from the email provider's servers, which post for many businesses from shared addresses; the signature is the secret" },
  },
  // EML-06 (owner (782) א): a customer email's open pixel and counted click (only while the business switched counting on)
  "/api/email/o/[token]": {
    guard: "database",
    functions: ["email_track"],
    limit:
      "EML-06: a 64-hex token only (anything else answers the pixel without a database call); after the lookup 60 a token and 300 a sender (keyed IP hash scope email-track, one of 4,096 bucket numbers kept in app.email_tracking_counts) in 10 minutes, then not counted",
    refusal: "the same transparent GIF (200) whatever the answer: a mail program never shows a broken image and nothing tells whether a token exists",
    sender: { leftOut: "a mail program and its image proxy (Gmail's, Outlook's) load the pixel from shared addresses for many customers of many businesses; the shared not-found limit would refuse real opens, and the pixel answers the same for every token" },
  },
  "/api/email/c/[token]": {
    guard: "database",
    functions: ["public_sender_check", "public_sender_miss", "email_track"],
    limit: SENDER + "a 64-hex token only; after the lookup 60 a token and 300 a sender (keyed IP hash scope email-track) in 10 minutes; a click redirects only to the target stored when the email was composed",
    refusal: TEXT_429,
    sender: "first",
  },
  "/api/billing/[provider]/webhook": {
    guard: "database",
    functions: ["billing_webhook"],
    limit:
      "BIL-03: refused (401) BEFORE the database unless the billing provider adapter's verifyWebhook accepts the signature over the exact body (the fake: HMAC-SHA256 hex in x-fake-billing-signature), bodies over 64 KB refused (413), a provider other than the deployment's answers 404; then 3,000 events a minute in total (app.billing_webhook_minutes), each provider event taken once (app.billing_webhook_events); a webhook never charges or applies a charge",
    refusal: "503 + Retry-After (the provider sends it again; an event already taken is answered duplicate); 400 / 401 / 404 / 413",
    sender: { leftOut: "(43) א: server-to-server from the billing provider's servers; the signature is the secret" },
  },
  "/api/v1/leads": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/leads/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/leads/upsert": {
    guard: "database",
    functions: ["api_rate_take", "api_upsert"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/contacts": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/contacts/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/contacts/upsert": {
    guard: "database",
    functions: ["api_rate_take", "api_upsert"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/companies": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/companies/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/companies/upsert": {
    guard: "database",
    functions: ["api_rate_take", "api_upsert"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/deals": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/deals/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/deals/upsert": {
    guard: "database",
    functions: ["api_rate_take", "api_upsert"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/tasks": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/tasks/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/notes": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/notes/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/products": {
    guard: "database",
    functions: ["api_rate_take", "api_list", "api_create"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/products/[id]": {
    guard: "database",
    functions: ["api_rate_take", "api_get", "api_update", "api_delete"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/v1/products/upsert": {
    guard: "database",
    functions: ["api_rate_take", "api_upsert"],
    limit: API_LIMIT,
    refusal: API_REFUSAL,
    sender: { leftOut: API_LEFT_OUT },
  },
  "/api/google-ads/leads/[hook]": {
    guard: "database",
    functions: ["google_lead_key", "google_lead_sender", "google_lead_submit"],
    limit:
      "CAP-13 (owner (818) א): 503 without any read until GOOGLE_ADS_LEADS_ENABLED=on (review M1); a hook that is not 32 hex answers 404, bodies over 64 KB refused (413); the key's envelope is only READ (google_lead_key; an unknown hook = 404, never counted); a sender (keyed IP hash, scope google-leads with the hook, 4,096 buckets per connection, no hash kept) with 30 wrong keys in 10 minutes to that connection gets 429 for that connection only, BEFORE the decrypt (google_lead_sender, delta review M1); the body's google_key is compared timing-safe BEFORE anything is written (wrong = 401, counted, and one redacted counter line); then 1,000 new leads per connection an hour and 3,000 a minute in total (app.ad_lead_rate_counts), a Google lead id taken once per business; intake_submit's 500 per form an hour",
    refusal: JSON_429 + " (Google sends it again; what was taken is not taken twice); 400 / 401 / 404 / 413 / 503",
    sender: { leftOut: "(43) א: server-to-server from Google's servers, which post for many businesses from shared addresses; the per-business key is the secret; wrong keys have their own count per connection and sender (google_lead_sender)" },
  },
  "/api/tiktok/leads": {
    guard: "database",
    functions: ["tiktok_lead_receive", "tiktok_lead_claim", "tiktok_lead_finish"],
    limit:
      "CAP-13 (owner (818) א): POST refused (401) BEFORE the database unless the TikTok-Signature header is the HMAC of the timestamp and the raw body with TIKTOK_APP_SECRET (timing-safe, five minutes' tolerance), bodies over 256 KB refused (413); then 100 lead ids a request, 1,000 new ones per connection an hour and 3,000 a minute in total (app.ad_lead_rate_counts), a lead id taken once per business; intake_submit's 500 per form an hour",
    refusal: JSON_429 + " (TikTok sends it again; what was taken is not taken twice); 400 / 401 / 413 / 503",
    sender: { leftOut: "(43) א: server-to-server from TikTok's servers, which post for many businesses from shared addresses; the signature is the secret" },
  },
  "/api/tiktok/leads/sweep": { guard: "secret", limit: "Bearer PUSH_DISPATCH_SECRET (timing-safe); woken by pg_cron every 5 minutes while a TikTok lead is due", refusal: "401" },
  "/api/meta/leads/sweep": { guard: "secret", limit: "Bearer PUSH_DISPATCH_SECRET (timing-safe); woken by pg_cron every 5 minutes while a Meta lead is due", refusal: "401" },
};

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const APP = join(ROOT, "src/app");

/** Every page and route of the app as its URL pattern (route groups left out). */
function appEntries(): string[] {
  const out: string[] = [];
  const walk = (dir: string, url: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(join(dir, entry.name), /^\(.*\)$/.test(entry.name) ? url : `${url}/${entry.name}`);
      } else if (/^(page|route)\.tsx?$/.test(entry.name)) {
        out.push(url === "" ? "/" : url);
      }
    }
  };
  walk(APP, "");
  return out.sort();
}

// The files of src/ do not change while this file runs, so the walk of src/app, file reads, existence checks and import
// closures are made once and shared by every case (each case asked again per entry, and the database-limited case alone
// took over 2 s, past vitest's 5 s timeout under a loaded machine). The assertions are unchanged.
let appFilesByPattern: Map<string, string[]> | null = null;

/** The page or route file of a URL pattern (route groups searched too). */
function entryFile(pattern: string): string {
  if (!appFilesByPattern) {
    const byPattern = new Map<string, string[]>();
    const walk = (dir: string, url: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path, /^\(.*\)$/.test(entry.name) ? url : `${url}/${entry.name}`);
        else if (/^(page|route)\.tsx?$/.test(entry.name)) {
          const key = url === "" ? "/" : url;
          byPattern.set(key, [...(byPattern.get(key) ?? []), path]);
        }
      }
    };
    walk(APP, "");
    appFilesByPattern = byPattern;
  }
  const files = appFilesByPattern.get(pattern) ?? [];
  if (files.length !== 1) throw new Error(`${pattern}: ${files.length} files`);
  return files[0];
}

const sourceTexts = new Map<string, string>();
/** A file's text, read once. */
function readSource(file: string): string {
  let text = sourceTexts.get(file);
  if (text === undefined) {
    text = readFileSync(file, "utf8");
    sourceTexts.set(file, text);
  }
  return text;
}

const fileChecks = new Map<string, boolean>();
/** Whether a path exists and is a file, checked once. */
function isSourceFile(path: string): boolean {
  let known = fileChecks.get(path);
  if (known === undefined) {
    known = existsSync(path) && statSync(path).isFile();
    fileChecks.set(path, known);
  }
  return known;
}

const IMPORT = /\bfrom\s+"(@\/[^"]+|\.{1,2}\/[^"]+)"/g;

const existence = new Map<string, boolean>();
/** Whether a path exists (a file or a folder, as existsSync), checked once. */
function fileExists(path: string): boolean {
  let known = existence.get(path);
  if (known === undefined) {
    known = existsSync(path);
    existence.set(path, known);
  }
  return known;
}

const closures = new Map<string, Map<string, string>>();

/** The file and every file of src/ it imports, directly or not (the code a request to it can run). Read only by callers. */
function importClosure(start: string, stop: ReadonlySet<string> = new Set()): Map<string, string> {
  const key = `${start}\0${[...stop].sort().join("\0")}`;
  const cached = closures.get(key);
  if (cached) return cached;
  const seen = new Map<string, string>();
  const resolve = (spec: string, from: string): string | null => {
    const base = spec.startsWith("@/") ? join(ROOT, "src", spec.slice(2)) : join(from, "..", spec);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")];
    return candidates.find((candidate) => /\.tsx?$/.test(candidate) && isSourceFile(candidate)) ?? null;
  };
  const stack = [start];
  while (stack.length > 0) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    const text = readSource(file);
    seen.set(file, text);
    for (const match of text.matchAll(IMPORT)) {
      const next = resolve(match[1], file);
      if (next && !seen.has(next) && !stop.has(relative(ROOT, next))) stack.push(next);
    }
  }
  closures.set(key, seen);
  return seen;
}

/** A sample address of a pattern, so the proxy's prefix rule can judge it. */
const sample = (pattern: string) => pattern.replace(/\[[^\]]+\]/g, "x0");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

const migrationFiles = readdirSync(join(ROOT, "supabase/migrations")).map((name) => ({
  name,
  text: readFileSync(join(ROOT, "supabase/migrations", name), "utf8"),
}));
const migrations = migrationFiles.map((f) => f.text).join("\n");

describe("OPS-02: every public path has a named limit", () => {
  it("every page and route the proxy lets through without a session is in the inventory, and nothing else is", () => {
    const publicOnes = appEntries().filter((pattern) => isPublicPath(sample(pattern)));
    expect(publicOnes).toContain("/f/[token]");
    expect(publicOnes.filter((p) => !(p in PUBLIC_ENTRY_POINTS)), "add these to PUBLIC_ENTRY_POINTS with their limit").toEqual([]);
    expect(Object.keys(PUBLIC_ENTRY_POINTS).filter((p) => !publicOnes.includes(p)), "no longer public or gone").toEqual([]);
  });

  it("every public prefix and pattern of the proxy covers only listed entries, and each covers one at least (RVW-132)", () => {
    const entries = appEntries();
    const files = new Set(["/sw.js", "/offline.html", "/manifest.webmanifest", "/robots.txt", "/sitemap.xml"]);
    for (const prefix of PUBLIC_PREFIXES) {
      const covered = entries.filter((pattern) => sample(pattern).startsWith(prefix));
      if (!files.has(prefix)) expect(covered.length, `${prefix} covers a page or route`).toBeGreaterThan(0);
      expect(covered.filter((p) => !(p in PUBLIC_ENTRY_POINTS)), `${prefix} covers unlisted entries`).toEqual([]);
    }
    for (const pattern of PUBLIC_PATTERNS) {
      const covered = entries.filter((entry) => pattern.test(sample(entry)));
      expect(covered.length, `${pattern} covers a route`).toBeGreaterThan(0);
      expect(covered.filter((p) => !(p in PUBLIC_ENTRY_POINTS)), `${pattern} covers unlisted entries`).toEqual([]);
    }
    // the payment webhook is one exact shape: a staff route beside it keeps the session check
    expect(isPublicPath("/api/payments/fake/webhook")).toBe(true);
    expect(isPublicPath("/api/payments/fake/recurring-webhook")).toBe(true);
    expect(isPublicPath("/api/payments/fake/recurring-webhook/x")).toBe(false);
    expect(isPublicPath("/api/billing/fake/webhook")).toBe(true);
    expect(isPublicPath("/api/billing/fake/webhook/x")).toBe(false);
    expect(isPublicPath("/api/email/inbound/fake")).toBe(true);
    expect(isPublicPath("/api/email/inbound/fake/x")).toBe(false);
    expect(isPublicPath("/api/email/inbound")).toBe(false);
    expect(isPublicPath(`/api/email/o/${"a".repeat(64)}`)).toBe(true);
    expect(isPublicPath(`/api/email/c/${"a".repeat(64)}`)).toBe(true);
    expect(isPublicPath(`/api/email/c/${"a".repeat(65)}`)).toBe(false);
    expect(isPublicPath(`/api/email/c/${"a".repeat(64)}/x`)).toBe(false);
    expect(isPublicPath(`/api/email/x/${"a".repeat(64)}`)).toBe(false);
    for (const path of ["/api/payments/", "/api/payments/summary", "/api/payments/fake/refunds", "/api/payments/fake/webhook/x", "/api/payments/a/b/webhook"]) {
      expect(isPublicPath(path), path).toBe(false);
    }
  });

  // One pass over the joined migrations for every name, instead of two scans of the whole text per function named (most
  // functions are defined late, so each scan read nearly all of it). The same facts as the per-function patterns
  // `function public\.<fn>\s*\(` and `grant execute on function public\.<fn>\s*\([^)]*\) to service_role`.
  let migrationIndex: { defined: Set<string>; grantedToService: Set<string> } | null = null;
  const migrationFacts = (fn: string) => {
    if (!migrationIndex) {
      migrationIndex = {
        defined: new Set([...migrations.matchAll(/function public\.(\w+)\s*\(/g)].map((m) => m[1])),
        grantedToService: new Set(
          [...migrations.matchAll(/grant execute on function public\.(\w+)\s*\([^)]*\) to service_role/g)].map((m) => m[1]),
        ),
      };
    }
    return { defined: migrationIndex.defined.has(fn), grantedToService: migrationIndex.grantedToService.has(fn) };
  };

  it("a database-limited entry names functions that exist and are for the service role only", () => {
    for (const [path, entry] of Object.entries(PUBLIC_ENTRY_POINTS)) {
      expect(entry.limit.length, path).toBeGreaterThan(10);
      if (entry.guard === "constant") {
        // OPS-05: called with the anon key, no argument, no table read, a constant answer
        expect(entry.limit, path).toMatch(/^no limit: answers a constant, reads nothing/);
        expect(entry.sender, path).toBeUndefined();
        expect(entry.functions?.length, path).toBeGreaterThan(0);
        const code = [...importClosure(entryFile(path)).values()].join("\n");
        expect(code, `${path} never uses the service key`).not.toMatch(/supabase\/service|SERVICE_ROLE/);
        // the route and what it imports reach the database only through the named functions: no other rpc, no table, no auth
        const rpcs = [...code.matchAll(/\.rpc\(\s*([^)]*)\)/g)].map((m) => m[1].trim());
        expect(rpcs.length, `${path} calls the database`).toBeGreaterThan(0);
        for (const call of rpcs) expect((entry.functions ?? []).map((fn) => `"${fn}"`), `${path}: .rpc(${call})`).toContain(call);
        expect(code, `${path} reads no table`).not.toMatch(/\.from\(/);
        expect(code, `${path} touches no auth`).not.toMatch(/\.auth\./);
        for (const fn of entry.functions ?? []) {
          expect(rpcs, `${path} calls .rpc("${fn}")`).toContain(`"${fn}"`);
          // judged in each migration file that defines it, never across files joined
          const defining = migrationFiles.filter((f) => new RegExp(`function public\\.${fn}\\s*\\(`).test(f.text));
          expect(defining.length, `${path}: a migration defines public.${fn}`).toBeGreaterThan(0);
          for (const file of defining) {
            const defs = [...file.text.matchAll(new RegExp(`create or replace function public\\.${fn}\\s*\\([\\s\\S]*?\\$\\$;`, "g"))];
            expect(defs.length, `${file.name}: public.${fn} is created once`).toBe(1);
            expect(defs[0][0], `${file.name}: public.${fn}() answers the constant true`).toMatch(
              new RegExp(`^create or replace function public\\.${fn}\\(\\)\\s*returns boolean\\s+language sql\\s+stable\\s+security invoker\\s+set search_path = ''\\s+as \\$\\$\\s*select true\\s*\\$\\$;$`),
            );
            expect(file.text, `${file.name}: public.${fn} granted to anon`).toMatch(
              new RegExp(`grant execute on function public\\.${fn}\\s*\\(\\) to anon`),
            );
          }
        }
        continue;
      }
      if (entry.guard === "anon-cached") {
        // LND-13: the anon key only, no argument, through an hour-long unstable_cache, only the named functions
        expect(entry.sender, path).toBeUndefined();
        expect(entry.functions?.length, path).toBeGreaterThan(0);
        // LND-14: the visit counter is judged on its own below; everything else the page runs uses no service key
        const code = [...importClosure(entryFile(path), new Set(entry.measure ? [entry.measure] : [])).values()].join("\n");
        expect(code, `${path} never uses the service key`).not.toMatch(/supabase\/service|SERVICE_ROLE|createServiceClient/);
        if (entry.measure) {
          expect([...importClosure(entryFile(path)).keys()].map((f) => relative(ROOT, f)), `${path} reaches its counter`).toContain(entry.measure);
          const counter = readFileSync(join(ROOT, entry.measure), "utf8");
          expect([...counter.matchAll(/\.rpc\(\s*([^,)]*)/g)].map((m) => m[1].trim()), `${entry.measure} calls only landing_event`).toEqual(['"landing_event"']);
          expect(counter, `${entry.measure} reads no table`).not.toMatch(/\.from\(/);
          expect(counter, `${entry.measure} touches no auth`).not.toMatch(/\.auth\./);
          expect(migrations, "public.landing_event is for the service role").toMatch(/grant execute on function public\.landing_event\(text, text, text\) to service_role;/);
        }
        const rpcs = [...code.matchAll(/\.rpc\(\s*([^)]*)\)/g)].map((m) => m[1].trim());
        for (const call of rpcs) expect((entry.functions ?? []).map((fn) => `"${fn}"`), `${path}: .rpc(${call}) takes no argument`).toContain(call);
        expect(code, `${path} reads no table`).not.toMatch(/\.from\(/);
        expect(code, `${path} touches no auth`).not.toMatch(/\.auth\./);
        expect(code, `${path} caches the read for an hour`).toMatch(/unstable_cache\([\s\S]*revalidate: 3600/);
        for (const fn of entry.functions ?? []) {
          expect(rpcs, `${path} calls .rpc("${fn}")`).toContain(`"${fn}"`);
          expect(migrations, `${path}: public.${fn}() takes no argument`).toMatch(new RegExp(`function public\\.${fn}\\(\\)`));
          expect(migrations, `${path}: public.${fn} granted to anon`).toMatch(new RegExp(`grant execute on function public\\.${fn}\\(\\) to anon`));
        }
        continue;
      }
      if (entry.guard !== "database") {
        expect(entry.functions, path).toBeUndefined();
        continue;
      }
      expect(entry.functions?.length, path).toBeGreaterThan(0);
      const code = [...importClosure(entryFile(path)).values()].join("\n");
      for (const fn of entry.functions ?? []) {
        // the page or route really reaches it: an .rpc("<fn>" call in the file or in what it imports
        expect(new RegExp(`\\.rpc\\(\\s*"${fn}"`).test(code), `${path} calls .rpc("${fn}"`).toBe(true);
        // judged from one index of the joined migrations (they are large; a function is named by many entries)
        expect(migrationFacts(fn).defined, `${path}: public.${fn}`).toBe(true);
        expect(migrationFacts(fn).grantedToService, `${path}: public.${fn} granted to service_role`).toBe(true);
      }
    }
  });

  it("OPS-02 (40), (42): every secret-link page and route takes the shared sender limit before anything that reads the database", () => {
    // the helpers of src/lib/public-sender-server.ts; the preview-bot path is left out on purpose (WAB-05 counts it first)
    const HELPERS = ["guardPublicPage", "guardPublicRoute"];
    const PREVIEW_PATH = new Set(["isPreviewBotRequest", "loadBotPreview", "botPreviewMetadata", "BotPreviewPage"]);
    const resolve = (spec: string, from: string): string | null => {
      const base = spec.startsWith("@/") ? join(ROOT, "src", spec.slice(2)) : join(from, "..", spec);
      return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((c) => fileExists(c)) ?? null;
    };
    const IMPORTS = /^import\s+(?!type\b)\{([^}]*)\}\s+from\s+"([^"]+)";/gm;
    for (const [path, entry] of Object.entries(PUBLIC_ENTRY_POINTS)) {
      if (entry.guard !== "database") continue;
      expect(entry.sender, `${path}: say "first" or why it is left out`).toBeDefined();
      const file = entryFile(path);
      const text = readSource(file);
      const body = text.replace(IMPORTS, "");
      const helperAt = Math.min(...HELPERS.map((h) => body.indexOf(`${h}(`)).filter((i) => i >= 0));
      if (entry.sender !== "first") {
        expect((entry.sender as { leftOut: string }).leftOut.length, path).toBeGreaterThan(20);
        expect(entry.functions, `${path} is left out: it does not name the shared limit`).not.toContain("public_sender_check");
        expect(Number.isFinite(helperAt), `${path} is left out but calls the helper`).toBe(false);
        continue;
      }
      expect(entry.functions, path).toEqual(expect.arrayContaining(["public_sender_check", "public_sender_miss"]));
      expect(Number.isFinite(helperAt), `${path} calls guardPublicPage() or guardPublicRoute()`).toBe(true);
      // a route counts a miss only for a response its handler marked "not found" (src/lib/public-not-found.ts)
      if (file.endsWith("route.ts")) {
        const reached = [...importClosure(file).entries()].filter(([f]) => !f.endsWith("public-not-found.ts")).map(([, code]) => code);
        expect(reached.some((code) => /markNotFound\(/.test(code)), `${path} marks its "not found" answer`).toBe(true);
      }
      // every function imported from a module that reaches the database (.rpc) is first called after the helper
      for (const match of text.matchAll(IMPORTS)) {
        const source = resolve(match[2], file);
        if (!source) continue;
        const reaches = [...importClosure(source).values()].some((code) => /\.rpc\(/.test(code));
        if (!reaches) continue;
        for (const raw of match[1].split(",")) {
          const name = raw.replace(/^\s*type\s+/, "").split(/\s+as\s+/).pop()?.trim();
          if (!name || HELPERS.includes(name) || PREVIEW_PATH.has(name) || /^[A-Z_]+$/.test(name)) continue;
          const at = body.search(new RegExp(`(?<![\\w.])${name}\\(`));
          if (at < 0) continue;
          expect(at, `${path}: ${name}() runs only after the shared sender limit`).toBeGreaterThan(helperAt);
        }
      }
    }
  });

  it("no code answers 429 by hand: every rate refusal goes through src/lib/public-rate-limit.ts", () => {
    // any 429 outside a comment counts (a literal status, a named constant, a ternary): only the helper holds one. Reading a
    // 429 (Supabase Auth's answer) is fine in these files; the staff report export answers the PDF quota refusal of RPT-02
    const allowed = new Set([
      "src/lib/public-rate-limit.ts",
      "src/lib/auth-transient.ts",
      "src/lib/errors.ts",
      "src/features/auth/actions.ts",
      "src/app/o/[orgId]/reports/[report]/export/route.ts",
      // RPT-04 (855) ב: a builder report's PDF answers the same RPT-02 quota refusal (a staff route, not public)
      "src/app/o/[orgId]/reports/custom/[reportId]/export/route.ts",
      // SMS-05: the InforU adapter reads InforU's own throttle answers (HTTP 429, StatusId -429); it answers nobody
      "src/features/messaging/providers/inforu.ts",
      // EML-01: the Resend adapter reads Resend's own throttle answer (HTTP 429); it answers nobody
      "src/features/messaging/providers/resend.ts",
      // DOC-06: the Morning adapter's error map reads Morning's own throttle answer (HTTP 429); it answers nobody
      "src/features/invoicing/providers/morning-api.ts",
      // AI-01: the Anthropic adapter reads Anthropic's own throttle answer (HTTP 429); it answers nobody
      "src/features/ai/providers/anthropic.ts",
      // API-06: the OpenAPI document describes the public API's own 429 (answered by src/features/public-api/server.ts through the helper); it answers nobody
      "src/features/developers/openapi.ts",
    ]);
    const offenders = sourceFiles(join(ROOT, "src"))
      .map((file) => relative(ROOT, file))
      .filter((file) => !allowed.has(file))
      .filter((file) =>
        readFileSync(join(ROOT, file), "utf8")
          .split("\n")
          .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\b429\b/.test(line.replace(/\/\/.*$/, ""))),
      );
    expect(offenders).toEqual([]);
  });

  it("the shared reply: 429, Retry-After, never cached, one Hebrew message", async () => {
    const json = rateLimitedJson({ ok: false, message: RATE_LIMITED_TEXT }, { headers: { "Access-Control-Allow-Origin": "*" } });
    expect(json.status).toBe(429);
    expect(json.headers.get("retry-after")).toBe(String(RATE_LIMIT_RETRY_SECONDS));
    expect(json.headers.get("cache-control")).toBe("no-store");
    expect(json.headers.get("access-control-allow-origin")).toBe("*");
    expect(await json.json()).toEqual({ ok: false, message: RATE_LIMITED_TEXT });

    const text = rateLimitedText(undefined, { retryAfterSeconds: 3600 });
    expect(text.status).toBe(429);
    expect(text.headers.get("retry-after")).toBe("3600");
    expect(text.headers.get("content-type")).toContain("text/plain");
    expect(await text.text()).toBe(RATE_LIMITED_TEXT);
    // a caller's header never overrides the shared ones
    expect(rateLimitedText("x", { headers: { "Cache-Control": "public" } }).headers.get("cache-control")).toBe("no-store");
  });
});
