import "server-only";

import { createExportHandler, createImportHandler, type BackgroundCalls } from "@/features/background/handlers";
import { BACKGROUND_RUN_BUDGET_MS } from "@/features/background/rules";
import { backgroundJobsReady, createBackgroundTokenSource, createUserClient } from "@/features/background/user-token";
import { createDigestHandler } from "@/features/digest/send-handler";
import { createReportHandler } from "@/features/report-schedules/send-handler";
import { createForwardHandler } from "@/features/inbound-email/forward-handler";
import { inboundEmailDomain, inboundEmailReady } from "@/features/inbound-email/providers/select";
import { createAccountantInviteHandler } from "@/features/accountant/invite-send-handler";
import { createInvitationHandler } from "@/features/invitations/send-handler";
import { createBillingNoticeHandler } from "@/features/billing-notices/send-handler";
import { createNotifyEmailHandler } from "@/features/notify-emails/send-handler";
import { createComputedJobHandler } from "@/features/computed-fields/job-handler";
import { createAiStepHandler } from "@/features/ai/automation-step-handler";
import { aiProvider } from "@/features/ai/providers/select";
import { createWebhookDeliverHandler } from "@/features/webhooks/deliver-handler";
import { sendWebhook } from "@/features/webhooks/deliver-server";
import { openWebhookSecret } from "@/features/webhooks/secret-server";
import { createSignupHandler } from "@/features/signup-emails/send-handler";
import { createWaitlistHandler, parseWaitlistClaimed } from "@/features/landing/waitlist-send";
import { createInvoiceIssueHandler } from "@/features/invoicing/issue-handler";
import { createInvoiceDocumentsHandler } from "@/features/invoicing/pull-handler";
import { invoiceProviderSourceFor } from "@/features/invoicing/providers/source-server";
import { AGREEMENT_VERSION } from "@/features/legal/agreement";
import { createPaymentLinkPageHandler } from "@/features/payment-links/page-handler";
import { createPaymentLinkRefundHandler } from "@/features/payment-links/refund-handler";
import { createRecurringChargeHandler } from "@/features/recurring-charge/handler";
import { decryptRecurringToken } from "@/features/recurring-charge/token-crypto";
import { paymentProvider } from "@/features/payment-links/providers/select";
import { createBillingHandler } from "@/features/subscription-billing/handler";
import { billingProviders } from "@/features/subscription-billing/providers/select";
import { decryptBillingToken, encryptBillingToken } from "@/features/subscription-billing/token-crypto";
import { downloadEmailAttachment, EMAIL_ATTACHMENT_BUCKET } from "@/features/messaging/email-attachments-server";
import { createSendHandler, marketingSmsEnabled } from "@/features/messaging/send-handler";
import { messagingProviders } from "@/features/messaging/providers/select";
import { createAdEventHandler } from "@/features/ad-platforms/event-handler";
import { adsProvider } from "@/features/ad-platforms/providers/select";
import { createAdSpendHandler, spendRowsPayload } from "@/features/ad-platforms/spend-handler";
import { openAdsToken } from "@/features/ad-platforms/token-server";
import { createCalendarPullHandler } from "@/features/external-calendars/pull-handler";
import { fetchIcs } from "@/features/external-calendars/fetch-server";
import { icsSecretContext, icsSecretsReady, openIcsUrl } from "@/features/external-calendars/secret-server";
import { createWhatsAppMediaHandler } from "@/features/whatsapp/cloud/media-handler";
import { whatsappCloudProvider } from "@/features/whatsapp/cloud/select";
import { openWhatsAppToken } from "@/features/whatsapp/cloud/token-server";
import { FILES_BUCKET } from "@/features/files/types";
import type { Json } from "@/lib/database.types";
import { logEvent } from "@/lib/log";
import { requestIdOf } from "@/lib/request-id";
import { bearerSecretMatches } from "@/lib/shared-secret";
import { createServiceClient } from "@/lib/supabase/service";

import { createRegistry, parseClaimed, type ClaimedJob } from "./registry";
import { runJobs, type QueueCalls, type RunLog, type RunSummary } from "./runner";

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// SMS-05: the app's own origin, for the links an SMS carries (the composer refuses a text that needs one without it)
const siteOrigin = () => process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "") ?? "";

// IMP-04: a background job holds its claim this long (it hands the job back at BACKGROUND_RUN_BUDGET_MS)
const BACKGROUND_LEASE_SECONDS = 900;

/**
 * EML-01 delta review (1): the route's limit (= `maxDuration` of src/app/api/jobs/run/route.ts, kept equal by a unit test)
 * and the lease a message job is claimed with (claim_jobs' default: the message pass passes none). An email whose worst
 * case does not fit in the lesser of what is left of either is handed back uncounted before its send check.
 */
export const JOBS_RUN_MAX_MS = 180_000;
const MESSAGE_LEASE_MS = 120_000;

// review 8: the daily summaries' share of a run: claimed 5 at a time, for at most 15 seconds a run (the rest wait a minute)
const DIGEST_BATCH = 5;
const DIGEST_BUDGET_MS = 15_000;
// LND-13's sender: the landing waitlist's emails, claimed 10 at a time, for at most 10 seconds a run (after the summaries)
const WAITLIST_BATCH = 10;
const WAITLIST_BUDGET_MS = 10_000;
// FLD-12: the computed values' batches (each one bounded in the database), claimed 2 at a time, for at most 10 seconds a run
const COMPUTED_BATCH = 2;
const COMPUTED_BUDGET_MS = 10_000;
// AUT-14 (review M4): automations' AI steps (each one model call within its tier's timeout, at most 60 s), claimed 3 at a
// time and run side by side, after the import/export pass, in their own small share: batches start only for
// AI_STEP_BUDGET_MS and only while the run is younger than AI_STEP_START_BEFORE_MS, so the pass never takes the import/export
// pass's time and the run still ends well under JOBS_RUN_MAX_MS (worst case: started by 60 s, a 60 s call, then the webhooks)
const AI_STEP_BATCH = 3;
const AI_STEP_BUDGET_MS = 8_000;
const AI_STEP_START_BEFORE_MS = 60_000;
// WA-05 (owner (769) א): inbound WhatsApp media (each download within 30 s and one upload), claimed 3 at a time and run side
// by side after the AI steps, batches started for at most 8 s and only while the run is younger than 60 s, so the run still
// ends well under JOBS_RUN_MAX_MS (worst case: started by 60 s, a 30 s download and its upload, then the webhooks)
const MEDIA_BATCH = 3;
const MEDIA_BUDGET_MS = 8_000;
const MEDIA_START_BEFORE_MS = 60_000;
// ADS-02 .. ADS-04: the ad platform events and daily spend pulls, a few side by side, in their own small share
const ADS_BATCH = 5;
const ADS_BUDGET_MS = 8_000;
const ADS_START_BEFORE_MS = 62_000;
// GAP-07: external calendar reads (each at most 5 s of DNS and 10 s on the network), a few side by side after the ads, in
// their own small share: batches start for at most 6 s and only while the run is younger than 66 s (worst case: started by
// 66 s, a 15 s read, then the webhooks' 12 s and their last 10 s send, about 103 s, under JOBS_RUN_MAX_MS)
const CALENDAR_BATCH = 5;
const CALENDAR_BUDGET_MS = 6_000;
const CALENDAR_START_BEFORE_MS = 66_000;
// API-04: outgoing webhook deliveries (each at most 10 seconds on the network), claimed 20 at a time and sent side by side
// (at most 4 to one destination: the claim hands a busy destination's job back). The LAST pass, with its own fixed budget:
// batches start for up to WEBHOOK_BUDGET_MS after every other pass ended, whatever is left of their 50 s, so even a long
// message backlog leaves the webhooks about 12 s a run; the route then ends by about 75 s, under JOBS_RUN_MAX_MS.
const WEBHOOK_BATCH = 20;
const WEBHOOK_BUDGET_MS = 12_000;

/** What is left for a job: the lesser of its lease (from its claim) and the run (from the route's start). */
export function jobTimeLeftMs(now: number, claimedAt: number, routeStartedAt: number): number {
  return Math.min(claimedAt + MESSAGE_LEASE_MS - now, routeStartedAt + JOBS_RUN_MAX_MS - now);
}

/**
 * The background job worker (OPS-04), route POST /api/jobs/run. Called by the database (app.wake_job_worker, through
 * pg_net, every minute while work is due), never by a user: it carries the push dispatcher's shared secret, checked
 * timing-safe before anything else. With the service role it calls only public.claim_jobs(), public.finish_job() and,
 * for message.send, public.job_message_may_send() and, for the WhatsApp Cloud adapter (WA-03 outbound, owner (760) א), public.whatsapp_job_compose(), and, for a composing SMS provider (InforU, SMS-05), public.sms_job_compose() and public.sms_quota_return() (owner (326) ב), and for the composing email provider (Resend, EML-01, owner (195) א) public.email_job_compose() and public.email_quota_return(), for digest.send (USR-11 / WAB-03) only public.digest_job_compose(), for report.send (RPT-03) only public.scheduled_report_compose(), for invite.send (USR-09) only public.invitation_job_compose(), for accountant.invite (CHN-03, owner (829) ב) only public.accountant_invite_compose(), for email.forward (owner (783) א) only public.email_forward_compose(), for signup.send (WEB-05, owner (418) ב) only public.signup_job_compose(), for billing.notice (BIL-09, owner (511) א) only public.billing_notice_compose(), for notify.email (USR-02, owner (823) ב) only public.notify_email_compose(), for waitlist.send (LND-13's sender, owner (491) א; the only kind without a business, claimed in its own pass) only public.waitlist_claim_jobs(), public.waitlist_job_compose() and public.waitlist_job_sent(), for invoice.issue (DOC-07, owner (398) א) only public.invoice_issue_claim() and public.invoice_issue_record(), for documents.pull and documents.import (DOC-11 / DOC-12, owner (270) (2) א) only public.invoice_documents_claim() and public.invoice_documents_record(), for payment_link.create (LNK-02, owner (394) א) only public.payment_link_page_claim() and public.payment_link_page_record(), for payment_link.refund (LNK-07) only public.payment_link_refund_claim() and public.payment_link_refund_record(), for recurring.charge (SUB-06..08, owner (780) א) only public.recurring_charge_claim() and public.recurring_charge_record(), for billing.charge (BIL-03/04/07, owner (419) א) only public.billing_claim() and public.billing_record(), for computed.refresh and computed.number (FLD-12, owner (540) ב, (542) ב) only public.computed_refresh_run() and public.computed_number_run(), for webhook.deliver (API-04, owner (636) א) only public.webhook_delivery_claim() and public.webhook_delivery_record(), for ai.step (AUT-14, owner (707) א) only public.ai_step_compose() and public.ai_step_record(), for whatsapp.media (WA-05, owner (769) א) only public.whatsapp_media_claim() and public.whatsapp_media_record(), for ads.event and ads.spend (ADS-02 .. ADS-04, owner (781) א) only public.ad_event_claim(), public.ad_event_record(), public.ad_spend_claim() and public.ad_spend_record(), for calendar.pull (GAP-07, owner (825) א) only public.external_calendar_claim() and public.external_calendar_record(), writing Storage only at the path the claim answered (record-files, upsert off), reading Storage only at the paths the composer answered (email-attachments-server.ts); for import.run and export.run (IMP-04, owner (155) א, (160) א) only
 * public.background_job_begin(), background_job_progress() and background_job_end(), and, through the token source it hands
 * this client to (src/features/background/user-token.ts), background_job_token() before every signing of the person's token. No table is read or written with
 * the service role, and Storage is read only in the one line that hands the attachment downloader a reader of record-files (CLAUDE.md hard rule 5, wave 3 use (1)): a background job's own work is done with a short-lived token
 * of the person who ordered it (src/features/background/user-token.ts), made only from the claims begin answered.
 * Only kinds with a ready handler are claimed: message.send only with a provider configured for a channel, the two
 * background kinds only when the signer is set up (backgroundJobsReady).
 */
export async function runJobsRoute(request: Request): Promise<Response> {
  const routeStartedAt = Date.now();
  // when each message job was claimed, for jobTimeLeftMs
  const claimedAt = new Map<string, number>();
  const secret = process.env.PUSH_DISPATCH_SECRET?.trim();
  if (!secret) return json(503, { error: "jobs are not configured" });
  if (!bearerSecretMatches(request.headers.get("authorization"), secret)) return json(401, { error: "unauthorized" });
  const supabase = createServiceClient();
  if (!supabase) return json(503, { error: "jobs are not configured" });

  // MSG-01: one provider per channel; message.send is registered while any channel has one
  const providers = messagingProviders();
  const registry = createRegistry({
    "message.send": Object.keys(providers).length > 0
      ? createSendHandler({
          providerFor: (channel) => providers[channel] ?? null,
          // SMS-05c (owner (431)): marketing SMS only once the owner sets SMS_MARKETING_ENABLED=on
          smsMarketingOn: () => marketingSmsEnabled(process.env),
          maySend: async (job) => {
            const { data, error } = await supabase.rpc("job_message_may_send", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("send check failed");
            return data;
          },
          // SMS-05: the InforU sender's text, number and sender (service_role, the live lease only)
          compose: async (job) => {
            const { data, error } = await supabase.rpc("sms_job_compose", { p_job: job.id, p_lease: job.lease, p_site_url: siteOrigin() });
            if (error) throw new Error("compose failed");
            return data;
          },
          // owner (326) ב: an SMS the adapter never got to InforU gives its count back (the live lease only)
          returnQuota: async (job) => {
            const { data, error } = await supabase.rpc("sms_quota_return", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("quota return failed");
            return data;
          },
          // EML-01: the Resend sender's address, subject, text, reply-to and file paths (service_role, the live lease only)
          composeEmail: async (job) => {
            const { data, error } = await supabase.rpc("email_job_compose", { p_job: job.id, p_lease: job.lease, p_site_url: siteOrigin() });
            if (error) throw new Error("compose failed");
            return data;
          },
          // owner (783) א: while the deployment takes inbound email, the Reply-To is this job's reply+<token>@<domain> alone
          replyDomain: () => (inboundEmailReady() ? inboundEmailDomain() : null),
          returnEmailQuota: async (job) => {
            const { data, error } = await supabase.rpc("email_quota_return", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("quota return failed");
            return data;
          },
          // owner (195) א: the files only at the paths the composer answered, of the job's own business, bucket record-files.
          // RVW-104: the client stays here; the downloader gets only a reader bound to that one bucket.
          // WA-03 outbound (owner (760) א): the number, the business's connection and token's ciphertext, and the text or the
          // approved template (service_role, the live lease only); the wallet is charged there
          composeWhatsApp: async (job) => {
            const { data, error } = await supabase.rpc("whatsapp_job_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
          openWhatsAppToken: (sealed, job) => openWhatsAppToken(sealed, job.organization_id),
          loadAttachment: (ref, job, timeoutMs) =>
            downloadEmailAttachment((path) => supabase.storage.from(EMAIL_ATTACHMENT_BUCKET).download(path), ref, job.organization_id, timeoutMs),
          timeLeftMs: (job) => jobTimeLeftMs(Date.now(), claimedAt.get(job.id) ?? routeStartedAt, routeStartedAt),
        })
      : null,
  });

  // DOC-06: the fake, or Morning made per job from the claim's credentials (decrypted in memory, never logged or kept)
  const invoiceProvider = invoiceProviderSourceFor();
  const payments = paymentProvider();
  const billing = billingProviders();
  // USR-11 / WAB-03 (owner (267) א, (375) ב): the daily summary, through the email channel's provider; the composer re-checks
  // the plan key, the person's switch, the membership and the business on the live lease and computes the counts under the
  // recipient's own read rules. Review 8: its own pass after the customer messages, at most DIGEST_BATCH a claim and
  // DIGEST_BUDGET_MS a run, so a morning of summaries never holds a customer message back.
  const digestRegistry = createRegistry({
    "digest.send": providers.email
      ? createDigestHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("digest_job_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // RPT-03 (owner (386) א): a scheduled report email (its name, the period and a link; never a number), in the same staff
    // pass and budget as the summaries; the composer re-checks the business, the schedule, the report and the recipient
    "report.send": providers.email
      ? createReportHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("scheduled_report_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // USR-09 (owner (387) א): a staff invitation email, the fixed text; the composer re-checks the invitation, the business
    // and the person who asked, and mints the link's new token (only its SHA-256 is stored)
    "invite.send": providers.email
      ? createInvitationHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("invitation_job_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // CHN-03 (owner (829) ב): the accountant invitation email, the fixed text with a link to the accountant's area; the
    // composer re-checks the grant (still pending, not expired), the business and its owner who asked, on the live lease
    "accountant.invite": providers.email
      ? createAccountantInviteHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("accountant_invite_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // owner (783) א: a customer's reply that came back to the system, forwarded to the person's own mailbox; the composer
    // re-checks the business, the stored reply, the record and the person (an active member who reads it) on the live lease
    "email.forward": providers.email
      ? createForwardHandler({
          provider: providers.email,
          siteOrigin,
          inboundDomain: () => inboundEmailDomain(),
          compose: async (job) => {
            const { data, error } = await supabase.rpc("email_forward_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // WEB-05 (owner (418) ב): the two service emails to a new sign-up (welcome, the trial is about to end), the fixed text;
    // the composer re-checks the business (still on its trial, open), its owner and the trial's end on the live lease
    "signup.send": providers.email
      ? createSignupHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("signup_job_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // BIL-09 (owner (511) א): the email to a business's owners when a charge of Mexuz's billing fails, the fixed text; the
    // composer re-checks the request (still the customer's failed try), the business and its active owner on the live lease
    "billing.notice": providers.email
      ? createBillingNoticeHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("billing_notice_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // USR-02 (owner (823) ב): a notification email to a member of staff (a new lead, a mention, an assigned task), the fixed
    // text; the composer re-checks the notification (still unread), the person's switch and quiet hours, the business, the
    // membership and the record's read rule on the live lease
    "notify.email": providers.email
      ? createNotifyEmailHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("notify_email_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
        })
      : null,
    // DOC-07 (owner (398) א): a document through the invoice provider this deployment offers (only the fake, refused on
    // Vercel production and preview); the claim re-checks the request, its requester, the provider and the business, and
    // the record keeps the provider's answer as the server (never a person's session)
    "invoice.issue": invoiceProvider
      ? createInvoiceIssueHandler({
          provider: invoiceProvider,
          // DOC-06 (delta review): one deadline for the whole run, the job's lease less a margin
          timeLeftMs: (job) => jobTimeLeftMs(Date.now(), claimedAt.get(job.id) ?? routeStartedAt, routeStartedAt),
          calls: {
            claim: async (job) => {
              const { data, error } = await supabase.rpc("invoice_issue_claim", { p_job: job.id, p_lease: job.lease });
              if (error) throw new Error("claim failed");
              return data;
            },
            record: async (job, result) => {
              const { data, error } = await supabase.rpc("invoice_issue_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
              if (error) throw new Error("record failed");
              return data;
            },
          },
        })
      : null,
    // DOC-11 / DOC-12 (owner (270) (2) א): one page of the documents the provider holds; the claim re-checks the pull, the
    // provider and the business, the record matches each document to a contact or keeps it "to assign", as the server
    ...(() => {
      const handler = invoiceProvider
        ? createInvoiceDocumentsHandler({
            provider: invoiceProvider,
            timeLeftMs: (job) => jobTimeLeftMs(Date.now(), claimedAt.get(job.id) ?? routeStartedAt, routeStartedAt),
            calls: {
              claim: async (job) => {
                const { data, error } = await supabase.rpc("invoice_documents_claim", { p_job: job.id, p_lease: job.lease });
                if (error) throw new Error("claim failed");
                return data;
              },
              record: async (job, result) => {
                const { data, error } = await supabase.rpc("invoice_documents_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
                if (error) throw new Error("record failed");
                return data;
              },
            },
          })
        : null;
      return { "documents.pull": handler, "documents.import": handler };
    })(),
    // LNK-02 (owner (394) א): a payment link's hosted page through the payment provider this deployment offers (only the
    // fake, refused on Vercel production and preview); the claim re-checks the link and the business, the record keeps the
    // provider's id and page as the server
    "payment_link.create": payments
      ? createPaymentLinkPageHandler({
          provider: payments,
          calls: {
            claim: async (job) => {
              const { data, error } = await supabase.rpc("payment_link_page_claim", { p_job: job.id, p_lease: job.lease });
              if (error) throw new Error("claim failed");
              return data;
            },
            record: async (job, result) => {
              const { data, error } = await supabase.rpc("payment_link_page_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
              if (error) throw new Error("record failed");
              return data;
            },
          },
        })
      : null,
    // LNK-07 (owner (394) א): a refund of a link's payment through the same provider; the claim re-checks the request, its
    // requester (an owner or admin) and the payment, and the record writes the refund only after the provider answered ok
    "payment_link.refund": payments
      ? createPaymentLinkRefundHandler({
          provider: payments,
          calls: {
            claim: async (job) => {
              const { data, error } = await supabase.rpc("payment_link_refund_claim", { p_job: job.id, p_lease: job.lease });
              if (error) throw new Error("claim failed");
              return data;
            },
            record: async (job, result) => {
              const { data, error } = await supabase.rpc("payment_link_refund_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
              if (error) throw new Error("record failed");
              return data;
            },
          },
        })
      : null,
    // SUB-06..08 (owner (780) א): a recurring billing cycle's automatic charge through the business's clearing provider (the
    // payment provider this deployment offers; only the fake, refused on Vercel production and preview), or its hosted card
    // page; the claim re-checks the billing, the business, the keys and the method, the record keeps the provider's answer
    // as the server, and the token is INT-02 ciphertext in the database, opened in memory for one call
    "recurring.charge": payments
      ? createRecurringChargeHandler({
          provider: payments,
          decrypt: decryptRecurringToken,
          calls: {
            claim: async (job) => {
              const { data, error } = await supabase.rpc("recurring_charge_claim", { p_job: job.id, p_lease: job.lease });
              if (error) throw new Error("claim failed");
              return data;
            },
            record: async (job, result) => {
              const { data, error } = await supabase.rpc("recurring_charge_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
              if (error) throw new Error("record failed");
              return data;
            },
          },
        })
      : null,
    // BIL-03/04/07 (owner (419) א): Mexuz's own billing of a business through the billing providers this deployment offers
    // (only the fakes, refused on Vercel production and preview); the claim re-checks the request, the business, the owner and
    // the subscription, the record keeps the provider's answer as the server, and the token is INT-02 ciphertext in the database
    "billing.charge": billing
      ? createBillingHandler({
          provider: billing.billing,
          invoices: billing.invoices,
          crypto: { encrypt: encryptBillingToken, decrypt: decryptBillingToken },
          calls: {
            claim: async (job) => {
              const { data, error } = await supabase.rpc("billing_claim", { p_job: job.id, p_lease: job.lease });
              if (error) throw new Error("claim failed");
              return data;
            },
            record: async (job, result) => {
              const { data, error } = await supabase.rpc("billing_record", { p_job: job.id, p_lease: job.lease, p_result: result as Json });
              if (error) throw new Error("record failed");
              return data;
            },
          },
        })
      : null,
  });

  // LND-13's sender (owner (491) א): the one email to an address of the landing page's "notify me" list, through the email
  // channel's provider. The job names no business, so claim_jobs never takes it: its own claim, its own parser, the same
  // finish (id and lease only). The composer re-checks the row, the plan, the consent and the address on the live lease.
  const waitlistRegistry = createRegistry({
    "waitlist.send": providers.email
      ? createWaitlistHandler({
          provider: providers.email,
          siteOrigin,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("waitlist_job_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
          record: async (job, sent, code) => {
            const { data, error } = await supabase.rpc("waitlist_job_sent", { p_job: job.id, p_lease: job.lease, p_sent: sent, p_code: code });
            if (error) throw new Error("record failed");
            return data;
          },
        })
      : null,
  });

  // FLD-12 (owner (540) ב, (542) ב): the stored computed values' refresh and the numbering of existing records, done wholly
  // in the database by one service_role function per kind (one bounded batch each); always registered (no provider)
  const computedRegistry = createRegistry({
    "computed.refresh": createComputedJobHandler({
      run: async (job) => {
        const { data, error } = await supabase.rpc("computed_refresh_run", { p_job: job.id, p_lease: job.lease });
        if (error) throw new Error("run failed");
        return data;
      },
    }),
    "computed.number": createComputedJobHandler({
      run: async (job) => {
        const { data, error } = await supabase.rpc("computed_number_run", { p_job: job.id, p_lease: job.lease });
        if (error) throw new Error("run failed");
        return data;
      },
    }),
  });

  // AUT-14 (owner (707) א): one AI step of an automation, while a model provider is configured (else the jobs wait); the
  // composer answers only the job's own record and reserves the automations' credit, the record saves the answer as a note or
  // a field marked "נוצר ב-AI" as the server; nothing goes to a customer
  const model = aiProvider();
  const aiStepRegistry = createRegistry({
    "ai.step": model
      ? createAiStepHandler({
          provider: model,
          compose: async (job) => {
            const { data, error } = await supabase.rpc("ai_step_compose", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("compose failed");
            return data;
          },
          record: async (job, input) => {
            const { data, error } = await supabase.rpc("ai_step_record", {
              p_job: job.id,
              p_lease: job.lease,
              p_outcome: input.outcome,
              p_text: input.text ?? undefined,
              p_model: input.model ?? undefined,
              p_input_tokens: input.inputTokens ?? undefined,
              p_output_tokens: input.outputTokens ?? undefined,
              p_input_trimmed: input.inputTrimmed,
              p_output_cut: input.outputCut,
              p_code: input.code ?? undefined,
            });
            if (error) throw new Error("record failed");
            return data;
          },
        })
      : null,
  });

  // WA-05 (owner (769) א): one inbound media item, while a WhatsApp Cloud provider is configured (else no worker asks for the
  // kind and the webhook queues none); the claim answers the media id, the connection's sealed token and the one path the
  // bytes may go to; the record keeps the file on the message's record only after the object is there as stated
  const cloud = whatsappCloudProvider();
  const mediaRegistry = createRegistry({
    "whatsapp.media": cloud
      ? createWhatsAppMediaHandler({
          provider: cloud,
          openToken: openWhatsAppToken,
          claim: async (job) => {
            const { data, error } = await supabase.rpc("whatsapp_media_claim", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("claim failed");
            return data;
          },
          record: async (job, input) => {
            const { data, error } = await supabase.rpc("whatsapp_media_record", {
              p_job: job.id,
              p_lease: job.lease,
              p_outcome: input.outcome,
              ...(input.outcome === "uploaded" ? { p_size: input.size, p_mime: input.mime } : {}),
              ...(input.outcome === "not_stored" ? { p_code: input.code } : {}),
            });
            if (error) throw new Error("record failed");
            return data;
          },
          upload: async (path, bytes, mime) => {
            const { error } = await supabase.storage.from(FILES_BUCKET).upload(path, bytes, { upsert: false, contentType: mime });
            return { ok: !error };
          },
        })
      : null,
  });

  // ADS-02 .. ADS-05 (owner (781) א): one conversion event to Meta or Google, and ADS-04 one day's spend pull, while an ads
  // provider is configured (ADS_PROVIDER, the fake only); the claims answer the account's sealed token, opened here in memory
  const ads = adsProvider();
  const adsRegistry = createRegistry({
    "ads.event": ads
      ? createAdEventHandler({
          provider: ads,
          openToken: openAdsToken,
          claim: async (job) => {
            const { data, error } = await supabase.rpc("ad_event_claim", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("claim failed");
            return data;
          },
          record: async (job, input) => {
            const { data, error } = await supabase.rpc("ad_event_record", {
              p_job: job.id,
              p_lease: job.lease,
              p_outcome: input.outcome,
              ...(input.outcome === "failed" ? { p_code: input.code } : {}),
            });
            if (error) throw new Error("record failed");
            return data;
          },
        })
      : null,
    "ads.spend": ads
      ? createAdSpendHandler({
          provider: ads,
          openToken: openAdsToken,
          claim: async (job) => {
            const { data, error } = await supabase.rpc("ad_spend_claim", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("claim failed");
            return data;
          },
          record: async (job, input) => {
            const { data, error } = await supabase.rpc("ad_spend_record", {
              p_job: job.id,
              p_lease: job.lease,
              p_outcome: input.outcome,
              ...(input.outcome === "pulled" ? { p_rows: spendRowsPayload(input.rows) } : {}),
              ...(input.outcome === "failed" ? { p_code: input.code } : {}),
            });
            if (error) throw new Error("record failed");
            return data;
          },
        })
      : null,
  });

  // GAP-07 (owner (825) א): one read of a person's external ICS calendar while a provider secrets key is set; the claim answers
  // the address's envelope, opened here in memory; the read follows API-04's address rule; the record keeps busy time only
  const calendarRegistry = createRegistry({
    "calendar.pull": icsSecretsReady()
      ? createCalendarPullHandler({
          claim: async (job) => {
            const { data, error } = await supabase.rpc("external_calendar_claim", { p_job: job.id, p_lease: job.lease });
            if (error) throw new Error("claim failed");
            return data;
          },
          record: async (job, input) => {
            const { data, error } = await supabase.rpc("external_calendar_record", {
              p_job: job.id,
              p_lease: job.lease,
              p_outcome: input.outcome,
              // (876) ב: the events with the count of those whose time zone could not be worked out
              ...(input.outcome === "ok"
                ? { p_events: { events: input.events, unread: input.unread } as unknown as Json, p_truncated: input.truncated }
                : { p_code: input.code }),
            });
            if (error) throw new Error("record failed");
            return data;
          },
          open: (envelope, context) => openIcsUrl(envelope, icsSecretContext(context.organizationId, context.calendarId, context.userId)),
          fetch: fetchIcs,
        })
      : null,
  });

  // API-04 (owner (636) א): one delivery of an outgoing webhook; the claim and the record end the job in the database (the
  // live lease only); the secret is opened here only for the one signature, the address judged again at the send
  const webhookRegistry = createRegistry({
    "webhook.deliver": createWebhookDeliverHandler({
      claim: async (job) => {
        const { data, error } = await supabase.rpc("webhook_delivery_claim", { p_job: job.id, p_lease: job.lease });
        if (error) throw new Error("claim failed");
        return data;
      },
      record: async (job, outcome) => {
        const { data, error } = await supabase.rpc("webhook_delivery_record", {
          p_job: job.id,
          p_lease: job.lease,
          p_ok: outcome.ok,
          p_http: outcome.status ?? null,
          p_code: outcome.code ?? null,
        });
        if (error) throw new Error("record failed");
        return data;
      },
      openSecret: openWebhookSecret,
      send: sendWebhook,
    }),
  });

  // IMP-04: the background kinds, claimed in their own pass with a longer lease, one job at a time
  const background: BackgroundCalls = {
    begin: async (job: ClaimedJob) => {
      // review 5: the app's current legal version, which the person must have signed
      const { data, error } = await supabase.rpc("background_job_begin", { p_job: job.id, p_lease: job.lease, p_legal_version: AGREEMENT_VERSION });
      if (error) throw new Error("begin failed");
      return data;
    },
    progress: async (job, importJobId, rowsDone, counts) => {
      const { data, error } = await supabase.rpc("background_job_progress", {
        p_job: job.id,
        p_lease: job.lease,
        ...(importJobId ? { p_import_job: importJobId } : {}),
        p_rows_done: rowsDone,
        p_counts: counts,
      });
      return error ? null : (data as string | null);
    },
    end: async (job, ok, counts, message, filePath) => {
      const { data, error } = await supabase.rpc("background_job_end", {
        p_job: job.id,
        p_lease: job.lease,
        p_ok: ok,
        p_counts: counts ?? undefined,
        p_message: message ?? undefined,
        p_file_path: filePath ?? undefined,
      });
      return error ? null : (data as string | null);
    },
  };
  const ready = backgroundJobsReady();
  const backgroundRegistry = createRegistry({
    // the token source asks public.background_job_token itself (this client, this job, this lease) before every signing
    "import.run": ready ? createImportHandler({ calls: background, tokenSource: (job) => createBackgroundTokenSource(supabase, job), userClient: createUserClient }) : null,
    "export.run": ready ? createExportHandler({ calls: background, tokenSource: (job) => createBackgroundTokenSource(supabase, job), userClient: createUserClient }) : null,
  });

  const calls = (leaseSeconds: number | undefined, channels: string[] | undefined): QueueCalls => ({
    claim: async (kinds, limit) => {
      // MSG-01: only messages of a channel with a provider are claimed; the others wait in the queue, uncounted
      const { data, error } = await supabase.rpc("claim_jobs", {
        p_kinds: kinds,
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
        p_channels: channels,
      });
      if (error) throw new Error("claim failed");
      if (leaseSeconds === undefined && Array.isArray(data)) {
        const at = Date.now();
        for (const row of data) {
          const id = row && typeof row === "object" && !Array.isArray(row) ? (row as Record<string, unknown>).id : undefined;
          if (typeof id === "string") claimedAt.set(id, at);
        }
      }
      return data;
    },
    finish: async (job, report) => {
      const { data, error } = await supabase.rpc("finish_job", {
        p_job: job.id,
        p_lease: job.lease,
        p_ok: report.ok,
        p_error: report.error ?? undefined,
        p_final: report.final,
        p_started: report.started,
        // MSG-03: the provider's receipt, kept on the job; the database records the message when the job ends
        p_provider: report.receipt?.provider ?? undefined,
        p_provider_message_id: report.receipt?.providerMessageId,
        p_provider_error_code: report.receipt?.errorCode,
      });
      if (error) return null;
      return data === "done" || data === "failed" || data === "dead" || data === "released" || data === "stale" ? data : null;
    },
  });

  try {
    const startedAt = Date.now();
    // OPS-06: the run's lines carry the request id the proxy set
    const requestId = requestIdOf(request.headers);
    const log: RunLog = (entry) => logEvent("error", "jobs.finish_not_recorded", { ...entry, request_id: requestId });
    // AUT-14 delta N3: while an AI provider is configured, ai.step is asked for at the start of every run (claim_jobs stamps
    // app.job_kind_seen), so a long import/export pass that leaves the AI pass no time never makes the engine think the AI
    // service is gone. A job this claim takes is handed straight back, uncounted (finish_job with started = false); the AI
    // pass below claims it again. Nothing new is called with the service key.
    if (aiStepRegistry.kinds.length > 0) {
      try {
        const early = calls(undefined, undefined);
        for (const job of parseClaimed(await early.claim(["ai.step"], 1))) {
          await early.finish(job, { ok: false, error: null, final: false, started: false });
        }
      } catch {
        // the AI pass claims again later in this run
      }
    }
    // WA-05 review (3): the same for the inbound WhatsApp media while the Cloud provider is configured, so the kind stays
    // "asked" (the webhook queues media only while a worker asked for it in the last day) however long the earlier passes run
    if (mediaRegistry.kinds.length > 0) {
      try {
        const early = calls(undefined, undefined);
        for (const job of parseClaimed(await early.claim(["whatsapp.media"], 1))) {
          await early.finish(job, { ok: false, error: null, final: false, started: false });
        }
      } catch {
        // the media pass claims again later in this run
      }
    }
    // ADS-04: the same for the daily spend pull (app.queue_ad_spend_pulls queues only while a worker asked for the kind)
    if (adsRegistry.kinds.includes("ads.spend")) {
      try {
        const early = calls(undefined, undefined);
        for (const job of parseClaimed(await early.claim(["ads.spend"], 1))) {
          await early.finish(job, { ok: false, error: null, final: false, started: false });
        }
      } catch {
        // the ads pass claims again later in this run
      }
    }
    // GAP-07: the same for the external calendars (app.queue_external_calendar_pulls queues only while a worker asked for the kind)
    if (calendarRegistry.kinds.length > 0) {
      try {
        const early = calls(undefined, undefined);
        for (const job of parseClaimed(await early.claim(["calendar.pull"], 1))) {
          await early.finish(job, { ok: false, error: null, final: false, started: false });
        }
      } catch {
        // the calendar pass claims again later in this run
      }
    }
    const messages = await runJobs(calls(undefined, Object.keys(providers)), registry, { log });
    // review 8: the daily summaries after the messages, in a small batch and their own budget
    const digestLeft = 50_000 - (Date.now() - startedAt);
    const digests: RunSummary =
      digestLeft > 5_000 && digestRegistry.kinds.length > 0
        ? await runJobs(calls(undefined, undefined), digestRegistry, { batch: DIGEST_BATCH, budgetMs: Math.min(digestLeft - 5_000, DIGEST_BUDGET_MS), log })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // LND-13's sender: the waitlist's emails after the summaries, in a small batch and their own budget
    const waitlistLeft = 50_000 - (Date.now() - startedAt);
    const waitlistCalls: QueueCalls = {
      claim: async (_kinds, limit) => {
        const { data, error } = await supabase.rpc("waitlist_claim_jobs", { p_limit: limit });
        if (error) throw new Error("claim failed");
        return parseWaitlistClaimed(data);
      },
      finish: calls(undefined, undefined).finish,
    };
    const waitlist: RunSummary =
      waitlistLeft > 5_000 && waitlistRegistry.kinds.length > 0
        ? await runJobs(waitlistCalls, waitlistRegistry, { batch: WAITLIST_BATCH, budgetMs: Math.min(waitlistLeft - 5_000, WAITLIST_BUDGET_MS), log })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // FLD-12: the computed values' batches after the waitlist, one job a claim, in their own budget
    const computedLeft = 50_000 - (Date.now() - startedAt);
    const computed: RunSummary =
      computedLeft > 5_000
        ? await runJobs(calls(undefined, undefined), computedRegistry, { batch: COMPUTED_BATCH, budgetMs: Math.min(computedLeft - 5_000, COMPUTED_BUDGET_MS), log })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // what the messages and summaries left of the run's time; a background job that does not fit waits for the next run
    const left = 50_000 - (Date.now() - startedAt);
    const jobs: RunSummary =
      left > 5_000 && backgroundRegistry.kinds.length > 0
        ? await runJobs(calls(BACKGROUND_LEASE_SECONDS, undefined), backgroundRegistry, { batch: 1, budgetMs: Math.min(left, BACKGROUND_RUN_BUDGET_MS), log })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // AUT-14 (review M4): the automations' AI steps after the import/export pass, 3 side by side, in their own small share
    const aiLeft = AI_STEP_START_BEFORE_MS - (Date.now() - startedAt);
    const aiSteps: RunSummary =
      aiLeft > 1_000 && aiStepRegistry.kinds.length > 0
        ? await runJobs(calls(undefined, undefined), aiStepRegistry, {
            batch: AI_STEP_BATCH,
            budgetMs: Math.min(aiLeft, AI_STEP_BUDGET_MS),
            log,
            concurrent: true,
          })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // WA-05: the inbound WhatsApp media after the AI steps, 3 side by side, in their own small share
    const mediaLeft = MEDIA_START_BEFORE_MS - (Date.now() - startedAt);
    const media: RunSummary =
      mediaLeft > 1_000 && mediaRegistry.kinds.length > 0
        ? await runJobs(calls(undefined, undefined), mediaRegistry, {
            batch: MEDIA_BATCH,
            budgetMs: Math.min(mediaLeft, MEDIA_BUDGET_MS),
            log,
            concurrent: true,
          })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // ADS-02 .. ADS-04: the ad platform events and spend pulls after the media, a few side by side, in their own small share
    const adsLeft = ADS_START_BEFORE_MS - (Date.now() - startedAt);
    const adsPass: RunSummary =
      adsLeft > 1_000 && adsRegistry.kinds.length > 0
        ? await runJobs(calls(undefined, undefined), adsRegistry, {
            batch: ADS_BATCH,
            budgetMs: Math.min(adsLeft, ADS_BUDGET_MS),
            log,
            concurrent: true,
          })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // GAP-07: the external calendar reads after the ads, a few side by side, in their own small share
    const calendarLeft = CALENDAR_START_BEFORE_MS - (Date.now() - startedAt);
    const calendars: RunSummary =
      calendarLeft > 1_000 && calendarRegistry.kinds.length > 0
        ? await runJobs(calls(undefined, undefined), calendarRegistry, {
            batch: CALENDAR_BATCH,
            budgetMs: Math.min(calendarLeft, CALENDAR_BUDGET_MS),
            log,
            concurrent: true,
          })
        : { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
    // API-04: the outgoing webhooks last, in their own fixed budget (not a share of the 50 s above)
    const webhooks: RunSummary = await runJobs(calls(undefined, undefined), webhookRegistry, {
      batch: WEBHOOK_BATCH,
      budgetMs: WEBHOOK_BUDGET_MS,
      log,
      concurrent: true,
    });
    const passes = [messages, digests, waitlist, computed, jobs, aiSteps, media, adsPass, calendars, webhooks];
    const total = (key: keyof RunSummary) => passes.reduce((sum, pass) => sum + pass[key], 0);
    const summary: RunSummary = {
      claimed: total("claimed"),
      done: total("done"),
      failed: total("failed"),
      ended: total("ended"),
      released: total("released"),
      unconfirmed: total("unconfirmed"),
    };
    return json(200, summary);
  } catch {
    return json(500, { error: "run failed" });
  }
}
