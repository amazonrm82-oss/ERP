import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { getSupabaseEnv } from "@/lib/env";

/**
 * Supabase client with the service-role key: bypasses Row Level Security.
 * Allowed only in the places listed in CLAUDE.md, hard rule 5, and in the
 * eslint allow-list (eslint.config.mjs; tests/unit/service-key-comment.test.ts
 * checks that every file of that list is named here). A new one is the owner's
 * decision. None of them acts for a signed-in user with the key, with one
 * approved exception (QUO-06, owner 26 October 2026): the server's write of a
 * quote's PDF, below.
 * - the lead intake (src/features/intake/server.ts and
 *   src/features/intake/public-form.ts), where a
 *   stranger's form submission arrives with no session. It only calls
 *   public.intake_submit() and reads a form's public settings by token
 *   (public.intake_form(); since OPS-02 a page view also hands over the
 *   visitor's keyed IP hash in the x-crm-sender header, so the function counts
 *   the view against the form's per-sender limit);
 * - the push dispatcher (src/features/notifications/push-server.ts), woken by
 *   the database with a shared secret. It calls public.claim_push_notifications()
 *   and reads and prunes push_subscriptions;
 * - the file cleanup (src/features/files/cleanup-server.ts), woken by the
 *   database at night with the same secret. It calls public.claim_orphan_objects()
 *   and public.finish_orphan_files(), and removes those objects only from the
 *   buckets in CLEANUP_BUCKETS: 'record-files' (files of deleted rows), 'avatars'
 *   (photos of deleted accounts and replaced photos) and 'org-logos' (replaced or
 *   cleared logos, and a deleted business's logo folder; never a logo in use);
 * - the background job worker (src/features/jobs/run-server.ts, route /api/jobs/run;
 *   OPS-04, the owner's wave 3 use (1) of 26 October 2026), woken by the database
 *   with the same secret. It calls only public.claim_jobs(), public.finish_job() and
 *   public.job_message_may_send() (the business, event time, HEB-09 pause and consent
 *   check of a message, answering no personal data; owner's conditions (52)-(55)); it
 *   registers message.send, through a provider (only the fake provider exists,
 *   which sends nothing), and, once the owner sets the JWT secret (IMP-04, owner (155) א,
 *   (160) א), import.run and export.run, for which it calls only
 *   public.background_job_begin(), public.background_job_token(),
 *   public.background_job_progress() and public.background_job_end(); the work itself
 *   runs under a short token for the ordering person, never with the service key; and,
 *   while the email channel has a provider, digest.send (USR-11 / WAB-03, owner (267) א, (375) ב), for which it calls
 *   only public.digest_job_compose() (the daily summary's counts under the recipient's own read rules), report.send
 *   (public.scheduled_report_compose(), RPT-03), invite.send (public.invitation_job_compose(), USR-09), accountant.invite
 *   (public.accountant_invite_compose(), CHN-03, owner (829) ב), signup.send
 *   (public.signup_job_compose(), WEB-05), waitlist.send in its own pass (public.waitlist_claim_jobs(),
 *   public.waitlist_job_compose() and public.waitlist_job_sent(), LND-13's sender, owner (491) א) and invoice.issue
 *   (public.invoice_issue_claim() and public.invoice_issue_record(), DOC-07);
 * - the payment provider's webhook (src/features/payment-links/webhook-server.ts, route
 *   /api/payments/<provider>/webhook; LNK-04, wave 3 use (2)): the client is made only after the
 *   provider adapter's signature check passed, and calls only public.payment_link_webhook(); the
 *   OPS-04 worker also calls public.payment_link_page_claim() / payment_link_page_record() (LNK-02,
 *   owner (394) א);
 *   and, for LNK-07, public.payment_link_refund_claim() / payment_link_refund_record();
 * - the clearing provider's recurring-charge webhook (src/features/recurring-charge/webhook-server.ts, route
 *   /api/payments/<provider>/recurring-webhook; SUB-06/07, owner (780) א): the client is made only after the
 *   provider adapter's signature check passed, and calls only public.recurring_charge_webhook(); the OPS-04
 *   worker also calls public.recurring_charge_claim() / recurring_charge_record() (recurring.charge);
 * - Mexuz's billing provider's webhook (src/features/subscription-billing/webhook-server.ts, route
 *   /api/billing/<provider>/webhook; BIL-03, owner (419) א, wave 3 use (2)): the client is made only
 *   after the provider adapter's signature check passed, and calls only public.billing_webhook();
 *   the OPS-04 worker also calls public.billing_claim() / billing_record() (billing.charge);
 * - InforU's delivery reports and replies (src/features/inforu-callbacks/webhook-server.ts,
 *   routes /api/sms/inforu/status/<secret> and /api/sms/inforu/inbound/<secret>; SMS-05,
 *   owner (318) א, wave 3 use (2)): the client is made only after the secret in the path
 *   passed (timing-safe), and calls only public.sms_delivery_status() and
 *   public.sms_inbound_reply(); the OPS-04 worker also calls public.sms_job_compose() and
 *   public.sms_quota_return() (owner (326) ב) for the InforU sender, and public.email_job_compose()
 *   and public.email_quota_return() for the Resend sender (EML-01, owner (195) א, (268) א), reading
 *   Storage objects of record-files only at the paths the composer answered
 *   (src/features/messaging/email-attachments-server.ts);
 * - the Meta Lead Ads webhook and its sweep (src/features/meta-leads/webhook-server.ts,
 *   routes /api/meta/leads and /api/meta/leads/sweep; CAP-11, owner 4 November 2026,
 *   answer (126) א): the client is made only after the X-Hub-Signature-256 check (or the
 *   sweep's shared secret) passed, and calls only public.meta_lead_receive(),
 *   public.meta_lead_claim() (which answers the page token's ciphertext, decrypted on the
 *   server with PROVIDER_SECRETS_KEY for one Graph API call) and public.meta_lead_finish()
 *   (the lead through intake_submit);
 * - the Google Ads lead form webhook (src/features/google-ads-leads/webhook-server.ts, route
 *   /api/google-ads/leads/<hook>; CAP-13, owner 23 December 2026, answer (818) א; only with GOOGLE_ADS_LEADS_ENABLED=on):
 *   calls only public.google_lead_key() (a read: the key's envelope, decrypted in memory),
 *   public.google_lead_sender() (one connection's wrong keys per sender) and, after the body's google_key
 *   matched timing-safe, public.google_lead_submit() (the lead through intake_submit);
 * - the TikTok Lead Generation webhook and its sweep (src/features/tiktok-leads/webhook-server.ts, routes
 *   /api/tiktok/leads and /api/tiktok/leads/sweep; CAP-13, owner (818) א): the client is made only after the
 *   signature (TIKTOK_APP_SECRET) or the sweep's shared secret passed, and calls only public.tiktok_lead_receive(),
 *   public.tiktok_lead_claim() (the access token's ciphertext, decrypted in memory for one API call) and
 *   public.tiktok_lead_finish() (the lead through intake_submit); and its "test connection"
 *   (src/features/tiktok-leads/test-server.ts; owner (835) ב, INT-01's pattern): called only after the person's session was
 *   checked as an owner or admin reading the connection, it calls only public.tiktok_test_claim() and tiktok_test_finish();
 * - the WhatsApp Cloud webhook (src/features/whatsapp/cloud/webhook-server.ts, route /api/whatsapp/webhook; WA-03,
 *   owner (523) א, wave 3 use (2)): the client is made only after the X-Hub-Signature-256 check passed, and calls only
 *   public.whatsapp_inbound_rate_take() (first, the limits in their own short transaction) and
 *   public.whatsapp_inbound() (messages and delivery statuses of a connected number; a new number's lead through
 *   intake_submit);
 * - the inbound email webhook (src/features/inbound-email/webhook-server.ts, route /api/email/inbound/<provider>;
 *   CAP-14 / EML-03 / EML-04, owner (524) ב, wave 3 use (2)): the client is made only after the provider adapter's
 *   signature check passed, and calls only public.email_inbound_rate_take() (first, the limits in their own short
 *   transaction) and public.email_inbound() (the intake address's lead through intake_submit, a BCC entry, a reply);
 * - "test connection" of a Meta page with its stored token (src/features/integrations/test-server.ts;
 *   INT-01, owner 10 November 2026, answer (227) ב), inside an owner's or admin's request AFTER their own session
 *   was checked: it calls only public.integration_test_claim() (the person checked again, 5 tests per connection
 *   in 10 minutes, the ciphertext and page id of that one connection) and public.integration_test_finish()
 *   (only verified_at / last_error_code and one log line, under CAP-11's page-ownership rule);
 * - Morning's "בדיקת חיבור" with the stored key (src/features/invoicing/test-server.ts; DOC-06, owner (481) ב,
 *   23 November 2026), inside an owner's or admin's request AFTER their own session was checked: it calls only
 *   public.invoice_provider_test_claim() (the person checked again, 5 tests per business in 10 minutes, that one
 *   business's envelope, account ref and environment) and public.invoice_provider_test_finish() (only verified_at /
 *   last_error_code);
 * - the sign-in lockout (src/features/auth/login-guard-server.ts; USR-13, owner 13 November 2026, answers
 *   (364) א and (370) א), called from the sign-in action before and after the Auth call: it calls only
 *   public.login_guard() with two keyed hashes (the typed address and the sender, HMAC with the
 *   IP hash secret of src/lib/keyed-ip-hash.ts), never the plain address, IP or password, and acts for no signed-in user;
 * - the public secret-link pages (owner's approved pattern: one service_role-only
 *   definer function per action that checks the token; no table access):
 *   - the personal calendar feed (src/features/calendar-feed/feed-server.ts):
 *     public.calendar_feed_events() only;
 *   - the booking page and the customer's booking link
 *     (src/features/booking/public-server.ts): public.booking_page_public(),
 *     booking_submit(), booking_manage_public(), booking_manage_cancel(),
 *     booking_manage_change() and (CAL-12, owner (177) ב) booking_manage_confirm() only;
 *   - the customer's quote page and its accept/decline
 *     (src/features/quotes/public-server.ts): public.quote_public(),
 *     quote_public_decide() and quote_public_version() only;
 *   - the customer's order page and its confirmation
 *     (src/features/orders/public-server.ts): public.order_public() and
 *     order_public_decide() only;
 *   - the customer's statement page (BAL-04)
 *     (src/features/statements/public-server.ts): public.statement_public() only;
 *   - the customer's page of one accounting document and its PDF (DOC-15, owner 18 November 2026, answer (414) א)
 *     (src/features/document-links/public-server.ts): public.document_public() and document_public_file() only, and a
 *     download of the one Storage object the latter answers;
 *   - the customer portal (PTL-02..PTL-04, owner 26 December 2026, answer (904) ב)
 *     (src/features/customer-portal/public-server.ts): public.portal_public() and portal_open() only;
 *   - a project's status for the customer (PRJ-07, owner 26 December 2026, answer (906) ב)
 *     (src/features/project-status/public-server.ts): public.project_status_public() only;
 *   - the shared lead quality report (ADS-06, owner's answer (790) א: one function for service_role, numbers only)
 *     (src/features/ad-report-links/public-server.ts): public.ad_report_public() only;
 *   - the monthly report to a client (CHN-02, ADS-06's pattern; an approved report only)
 *     (src/features/agency-reports/public-server.ts): public.agency_report_public() only;
 *   - the public business page (BIZ-01, owner 11 November 2026, answer (271) ב)
 *     (src/features/business-page/public-server.ts): public.business_page_public() and
 *     business_page_submit() only;
 *   - landing pages from templates (CMP-06, owner's answer (1139) ב, under BIZ-01's conditions)
 *     (src/features/landing-pages/public-server.ts): public.landing_page_public() and landing_page_submit() only;
 *   - a library item sent by a tracked link (LIB-02, owner 11 November 2026)
 *     (src/features/library-links/public-server.ts): public.library_link_public(), library_link_public_link() and
 *     library_link_public_file() only, and a 60-second signed link to the path the latter answers;
 *   - a customer email's open pixel and counted click (EML-06, owner's answer (782) א)
 *     (src/features/email-tracking/public-server.ts): public.email_track() only;
 *   - the form that fills an existing record by a personal link (BIZ-05, owner 11 November 2026, answer (271) ב)
 *     (src/features/prefill-links/public-server.ts): public.prefill_public() and prefill_public_submit() only;
 *   - the customer's answer page of the NPS survey (RET-03 follow-up, owner 27 December 2026, answer (923) א)
 *     (src/features/nps-survey/public-server.ts): public.nps_public() and nps_public_submit() only;
 *   - the customer's answer page of a closed ticket's satisfaction survey (TKT-05, owner 28 December 2026, answer (1031) א)
 *     (src/features/ticket-survey/public-server.ts): public.ticket_survey_public() and ticket_survey_public_submit() only;
 *   - the daily summary email's one-click stop link (USR-11 / WAB-03, owner 15 November 2026, answer (377) ב)
 *     (src/features/digest/stop-server.ts): public.digest_stop() only;
 *   - the public privacy-request page (PRK-02, owner 26 October 2026, wave 3 use (3))
 *     (src/features/privacy-requests/public-server.ts): public.privacy_request_page()
 *     and privacy_request_submit() only;
 *   - the landing page's "notify me" for a coming-soon plan (LND-13, owner 13 October 2026)
 *     (src/features/landing/waitlist-server.ts): public.landing_waitlist_submit() only;
 *   - the unsubscribe link of that list's one email (LND-13's sender, owner (491) א)
 *     (src/features/landing/waitlist-stop-server.ts): public.landing_waitlist_stop() only;
 *   - the landing page's cookieless counters (LND-14, owner's answer (388) א)
 *     (src/features/landing/measure-server.ts): public.landing_event() only;
 *   - the customer's preferences page and unsubscribe link (CNS-09 / CNS-10, owner's answer (225) א)
 *     (src/features/preferences/public-server.ts): public.consent_preferences_public() and
 *     consent_preferences_submit() only;
 *   - a document for signature (SGN-02, owner 9 November 2026, answer (191) א)
 *     (src/features/signatures/public-server.ts): public.signature_public(),
 *     signature_public_sign() and, after signing, signature_public_pdf() only (owner (223) ב,
 *     bytes compared with the SHA-256 when served); its signed PDF (src/features/signatures/pdf-server.ts):
 *     public.signature_pdf_public(), signature_pdf_public_store() and signature_pdf_store()
 *     only, uploading only to the path they answer;
 *   - the QR scan (src/features/qr-codes/scan-server.ts): public.qr_scan() only;
 *   - the site widget (src/features/site-widgets/public-server.ts):
 *     public.site_widget_public() and site_widget_submit() only;
 *   - the digital business card (src/features/business-cards/public-server.ts):
 *     public.business_card_public() and business_card_submit() only;
 *   - the customer's PDF download of a quote (src/features/quotes/pdf-public-server.ts,
 *     route GET /api/forms/quote/<token>/pdf): public.quote_public_pdf() only, and
 *     downloads only the path it answers, compared with its SHA-256;
 *   - the customer's PDF download of an order (src/features/orders/pdf-public-server.ts,
 *     route GET /api/forms/order/<token>/pdf): public.order_public_pdf() only, and
 *     downloads only the path it answers, compared with its SHA-256 (ORD-05 PDF);
 *   - the public subprocessors page (src/features/legal/subprocessors-public-server.ts,
 *     page /legal/subprocessors): public.subprocessors_public_page() only, cached for an hour;
 *   - the industry pages (src/features/landing/industries-public-server.ts, pages /industries/clinic and
 *     /industries/studio; ADM-06, owner (618) ב and (620) א): public.industry_kits_public() only (the public fields
 *     of published, not hidden kits), cached for an hour;
 *   - link previews for preview bots on the closed list of src/lib/preview-bots.ts
 *     (src/features/link-preview/preview-server.ts): public.link_preview_public()
 *     only (the business's display name and logo; no view counted, nothing changed);
 *   - the shared per-sender limit of the secret-link pages (OPS-02, owner's answers
 *     (40) ב and (42) ד, src/lib/public-sender-server.ts): public.public_sender_check()
 *     before the quote, order, statement and booking-manage pages and routes look their
 *     token up, and public.public_sender_miss() after they answered "not found" (the
 *     visitor's keyed IP hash, scope "public"); nothing else;
 * - the server's write of a quote's PDF (src/features/quotes/pdf-store-server.ts),
 *   one of the two uses inside a signed-in user's request (QUO-06 answer 3): called from
 *   pdf-server.ts (a Server Action and the staff file route) only after
 *   public.quote_pdf_allowed() or public.quote_pdf_remake_allowed() passed with
 *   the user's own session; it calls only
 *   public.quote_pdf_store(), which checks the named user again, and uploads
 *   (upsert off) only to the path that function answers;
 * - the server's write of an order's PDF (src/features/orders/pdf-store-server.ts), the
 *   same pattern (ORD-05 PDF, owner 1 November 2026): called from pdf-server.ts (Server
 *   Actions) only after public.order_pdf_allowed() passed with the user's own session; it
 *   calls only public.order_pdf_store() and uploads (upsert off) only to the path it answers;
 * - the signed PDF of an accepted quote (src/features/quotes/signed-pdf-server.ts; QUO-09,
 *   owner 1 November 2026, answers (3) א and (33) ב), the same pattern: the customer's decide
 *   route, after public.quote_public_answer() accepted, calls only
 *   public.quote_signed_pdf_public() and public.quote_signed_pdf_public_store() (the link's
 *   token is the right); staff's write, called from pdf-server.ts only after
 *   public.quote_signed_pdf_allowed() answered with the user's own session, calls only
 *   public.quote_signed_pdf_store(), which checks the named user again; both upload (upsert
 *   off) only to the path the function answers.
 * - the public REST API (src/features/public-api/server.ts; API-02, API-03, API-05, owner 2 December
 *   2026, answers (633) א, (634) א, (635) א): a server presents a business's API key; the file hashes it
 *   (SHA-256) and calls only public.api_list(), api_get(), api_create(), api_update(), api_delete()
 *   and api_upsert(), which check the key, the plan, the rate limits and the Idempotency-Key, then work
 *   with the rights of the key's member (their RLS, column grants and triggers);
 * - the accountant's download of a document's file (src/features/accountant/file-server.ts; CHN-03, owner
 *   23 December 2026, answer (828) ב; a second approved use inside a signed-in person's request): the person's own
 *   session first asks public.accountant_file_ticket() (the live grant, aal2, a file of a document), then the file
 *   calls only public.accountant_file() (service_role: takes the ticket once, judges the grant and the file again,
 *   logs the download, answers only the path) and signs that one path for a minute, or serves its bytes after they
 *   match its SHA-256;
 * Never import this from any other code that serves a signed-in user.
 * Returns null when the key is not configured.
 */
export function createServiceClient(): SupabaseClient<Database> | null {
  const env = getSupabaseEnv();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!env || !key) {
    return null;
  }
  return createClient<Database>(env.url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
