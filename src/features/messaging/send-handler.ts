import { parseEmailBlocks, type EmailBlock } from "@/features/message-templates/email-blocks";
import { isLogoPath, isOrgLogoPath, logoPublicUrl } from "@/features/branding/logo";
import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import {
  isMessageChannel,
  isMessageType,
  messagePurpose,
  type ComposedEmail,
  type ComposedSms,
  type ComposedWhatsApp,
  type ComposedWhatsAppSealed,
  type EmailAttachmentRef,
  type EmailTracking,
  type LoadedEmail,
  type MessageChannel,
  type MessagingProvider,
  type RecordEmailParts,
  type SmsParts,
} from "./providers/types";

/** The answer of public.job_message_may_send: never an address or a name. */
export type MaySendAnswer = { may_send: true } | { may_send: false; reason: string };

export type MaySendCall = (job: { id: string; lease: string }) => Promise<unknown>;

/** SMS-05: public.sms_job_compose for this job's live lease (service_role; the worker passes the site's origin). */
export type ComposeCall = (job: { id: string; lease: string }) => Promise<unknown>;

export type ComposeAnswer = { ok: true; content: ComposedSms } | { ok: false; code: string };

const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
// the composer's refusals that are not final (the job waits and is tried again). SMS-06: 'sms_balance' = the final text's
// segments did not fit the prepaid balance; the database already put the job back to wait (its finish changes nothing)
// WA-03 outbound: 'whatsapp_balance' = the wallet had no room; the database already put the job back to wait (as SMS-06)
const RETRY_REFUSALS = new Set(["paused", "site_url", "sms_balance", "whatsapp_balance"]);

/** Parses the composer's answer; anything malformed is null (a failed try, never a send). */
export function parseComposed(data: unknown): ComposeAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || !/^[+][0-9]{8,15}$/.test(r.to)) return null;
  if (typeof r.text !== "string" || r.text.trim() === "") return null;
  if (r.sender !== null && typeof r.sender !== "string") return null;
  return { ok: true, content: { to: r.to, sender: r.sender, text: r.text } };
}

export type ComposeWhatsAppAnswer = { ok: true; content: ComposedWhatsAppSealed } | { ok: false; code: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** WA-03 outbound: parses public.whatsapp_job_compose's answer strictly; anything malformed is null (a failed try). */
export function parseComposedWhatsApp(data: unknown): ComposeWhatsAppAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || !/^[+][1-9][0-9]{7,14}$/.test(r.to)) return null;
  if (typeof r.phone_number_id !== "string" || !/^[0-9]{1,40}$/.test(r.phone_number_id)) return null;
  if (typeof r.integration_id !== "string" || !UUID.test(r.integration_id)) return null;
  if (typeof r.secret !== "string" || r.secret.length === 0 || r.secret.length > 10_000) return null;
  const base = { to: r.to, phoneNumberId: r.phone_number_id, integrationId: r.integration_id, secret: r.secret };
  if (r.kind === "text") {
    if (typeof r.text !== "string" || r.text.trim() === "" || r.text.length > 4096) return null;
    return { ok: true, content: { ...base, kind: "text", text: r.text } };
  }
  if (r.kind === "template") {
    if (typeof r.template_name !== "string" || !/^[a-z0-9_]{1,100}$/.test(r.template_name)) return null;
    if (r.language !== "he" && r.language !== "en") return null;
    if (!Array.isArray(r.variables) || r.variables.length > 20 || !r.variables.every((v) => typeof v === "string" && v.length <= 1000)) return null;
    // owner (884) ב: a meeting message's link button: the customer's CAL-10b token (64 hex), else nothing
    if (r.button_url_suffix !== undefined && (typeof r.button_url_suffix !== "string" || !/^[0-9a-f]{64}$/.test(r.button_url_suffix))) return null;
    const button = typeof r.button_url_suffix === "string" ? { buttonUrlSuffix: r.button_url_suffix } : {};
    return { ok: true, content: { ...base, kind: "template", templateName: r.template_name, language: r.language, variables: r.variables as string[], ...button } };
  }
  return null;
}

export type ComposeEmailAnswer = { ok: true; content: ComposedEmail } | { ok: false; code: string };

const EMAIL_ADDRESS = /^[^@\s,;<>"'\\()]+@[^@\s,;<>"'\\()]+\.[^@\s,;<>"'\\().]+$/;
const ATTACHMENT_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isAddress = (value: unknown): value is string => typeof value === "string" && value.length <= 254 && EMAIL_ADDRESS.test(value);

function parseAttachment(value: unknown): EmailAttachmentRef | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r.bucket !== "record-files" || typeof r.path !== "string" || !ATTACHMENT_PATH.test(r.path)) return null;
  if (typeof r.name !== "string" || r.name.trim() === "" || typeof r.type !== "string" || r.type.trim() === "") return null;
  return { bucket: r.bucket, path: r.path, name: r.name, type: r.type };
}

const REPLY_LOCAL_PART = /^reply[+][0-9a-f]{32}$/;
// EML-06: the counting addresses the composer mints (a plain origin, then the route and a 64-hex token)
const TRACK_OPEN = /^https?:\/\/[A-Za-z0-9.:-]+\/api\/email\/o\/[0-9a-f]{64}$/;
const TRACK_CLICK = /^https?:\/\/[A-Za-z0-9.:-]+\/api\/email\/c\/[0-9a-f]{64}$/;

/**
 * EML-06, owner (782) א: the composer's `tracking` (absent while the business has it off). Anything malformed is null, and a
 * malformed answer of an email that has it is never sent: a pixel or a redirect we did not mint never goes out. A redirect
 * is kept only for a link the email lists as clickable.
 */
export function parseEmailTracking(value: unknown, links: readonly string[]): EmailTracking | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return "invalid";
  const r = value as Record<string, unknown>;
  if (typeof r.open !== "string" || !TRACK_OPEN.test(r.open)) return "invalid";
  if (!r.links || typeof r.links !== "object" || Array.isArray(r.links)) return "invalid";
  const out: Record<string, string> = {};
  for (const [url, via] of Object.entries(r.links as Record<string, unknown>)) {
    if (typeof via !== "string" || !TRACK_CLICK.test(via)) return "invalid";
    if (links.includes(url)) out[url] = via;
  }
  return { open: r.open, links: out };
}

/** FLD-04 / DSN-17: the logo's public address (a well-formed org-logos path only) and a "#rrggbb" colour, else nothing. */
function composedBrand(path: unknown, color: unknown, supabaseUrl: string | null | undefined, orgId: string | null): { brand?: { logoUrl: string | null; color: string | null } } {
  const logoUrl = isLogoPath(path) && (orgId === null || isOrgLogoPath(path, orgId)) ? (supabaseUrl === undefined ? logoPublicUrl(path) : logoPublicUrl(path, supabaseUrl)) : null;
  const hex = typeof color === "string" && /^#[0-9a-f]{6}$/.test(color) ? color : null;
  return logoUrl || hex ? { brand: { logoUrl, color: hex } } : {};
}

/**
 * EML-01: parses public.email_job_compose's answer strictly; anything malformed is null (a failed try, never a send).
 * Owner (783) א: the composer also answers this job's reply token (`reply_local_part`); while the deployment takes inbound
 * email (replyDomain, src/features/inbound-email/providers/select.ts) the Reply-To is ours alone, reply+<token>@<domain>, and
 * never a person's address; without it the composer's reply_to stays (owner (8) ב), so a reply never goes nowhere.
 */
export function parseComposedEmail(data: unknown, replyDomain: string | null = null, supabaseUrl?: string | null, orgId: string | null = null): ComposeEmailAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (!isAddress(r.to)) return null;
  if (typeof r.subject !== "string" || r.subject.trim() === "" || /[\r\n]/.test(r.subject)) return null;
  if (typeof r.text !== "string" || r.text.trim() === "") return null;
  if (typeof r.from_name !== "string") return null;
  if (r.reply_to !== null && !isAddress(r.reply_to)) return null;
  if (r.reply_local_part !== undefined && (typeof r.reply_local_part !== "string" || !REPLY_LOCAL_PART.test(r.reply_local_part))) return null;
  const replyTo = replyDomain !== null && typeof r.reply_local_part === "string" ? `${r.reply_local_part}@${replyDomain}` : r.reply_to;
  if (r.list_unsubscribe !== null && (typeof r.list_unsubscribe !== "string" || !/^https?:\/\/[^\s<>]+$/.test(r.list_unsubscribe))) return null;
  // delta review (2): a link that is not a plain https URL is left out (it is then plain text), never a failed answer
  const links = Array.isArray(r.links)
    ? r.links.filter((url): url is string => typeof url === "string" && url.length <= 2048 && /^https:\/\/[^\s<>"']+$/.test(url)).slice(0, 10)
    : [];
  if (!Array.isArray(r.attachments) || r.attachments.length > 5) return null;
  const attachments = r.attachments.map(parseAttachment);
  if (attachments.some((a) => a === null)) return null;
  const tracking = parseEmailTracking(r.tracking, links);
  if (tracking === "invalid") return null;
  return {
    ok: true,
    content: {
      to: r.to,
      fromName: r.from_name,
      subject: r.subject,
      text: r.text,
      replyTo,
      listUnsubscribe: r.list_unsubscribe,
      links,
      attachments: attachments as EmailAttachmentRef[],
      // EML-06: only while the business counts (absent otherwise)
      ...(tracking ? { tracking } : {}),
      // FLD-04 / DSN-17: display values only; a malformed one is left out, never a failed answer
      ...composedBrand(r.logo_path, r.brand_color, supabaseUrl, orgId),
      // CMP-05: display only; blocks that break the rule are left out, never a failed answer
      ...composedBlocks(r.blocks),
    },
  };
}

function composedBlocks(value: unknown): { blocks?: EmailBlock[] } {
  if (value === undefined || value === null) return {};
  const blocks = parseEmailBlocks(value);
  return blocks ? { blocks } : {};
}

/**
 * EML-01 delta review (1): the time one email may take, at worst, from the send check to Resend's answer: every file read
 * together (EMAIL_ATTACHMENT_READS_MS, when it has files), the provider's longest request for it, and a margin for the
 * database calls. Known from the payload alone, before anything is checked, counted or minted.
 */
export const EMAIL_ATTACHMENT_READS_MS = 30_000;
export const SEND_TIME_MARGIN_MS = 10_000;
export function emailWorstCaseMs(attachmentCount: number, uploadMs: number): number {
  return (attachmentCount > 0 ? EMAIL_ATTACHMENT_READS_MS : 0) + uploadMs + SEND_TIME_MARGIN_MS;
}

/** Whether a job is handed back uncounted (started = false) because the time left on its lease or the run is too short. */
export function handBackForTime(timeLeftMs: number | null, worstCaseMs: number): boolean {
  return timeLeftMs !== null && timeLeftMs < worstCaseMs;
}

function emailAttachmentCount(payload: Record<string, unknown>): number {
  const count = (value: unknown) => (Array.isArray(value) ? value.length : 0);
  return count(payload.file_ids) + count(payload.library_file_ids);
}

/**
 * SMS-05c (owner (431), 18 November 2026): marketing SMS (every type that is not a service type, and a job queued without a
 * type) stay off until the owner turns them on with SMS_MARKETING_ENABLED=on; any other value, or none, is off. Service
 * messages (meeting reminders, requested documents, collection, verification codes, punch card notices, instant replies)
 * always pass.
 */
export const MARKETING_SMS_OFF_CODE = "marketing_sms_off";
export function marketingSmsEnabled(env: Record<string, string | undefined>): boolean {
  return env.SMS_MARKETING_ENABLED === "on";
}

function parseAnswer(data: unknown): MaySendAnswer | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  if (r.may_send === true) return { may_send: true };
  if (r.may_send === false && typeof r.reason === "string") return { may_send: false, reason: r.reason };
  return null;
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/**
 * EML-02: the ids of an email sent from a record's card (app.job_payload_ok holds their shape); undefined when the job
 * carries none of them, so every other message is handed over exactly as before.
 */
export function recordEmailParts(payload: Record<string, unknown>): RecordEmailParts | undefined {
  const { template_id: template, deal_id: deal, file_ids: files, library_file_ids: library, reply_to_user_id: replyTo, automation_id: automation } = payload;
  if (deal === undefined && files === undefined && library === undefined && replyTo === undefined && automation === undefined) return undefined;
  return {
    templateId: isId(template) ? template : null,
    dealId: isId(deal) ? deal : null,
    fileIds: Array.isArray(files) ? files.filter(isId) : [],
    libraryFileIds: Array.isArray(library) ? library.filter(isId) : [],
    replyToUserId: isId(replyTo) ? replyTo : null,
    // AUT-08: an automation's email (app.automation_send_email)
    ...(isId(automation) ? { automationId: automation } : {}),
  };
}

/**
 * SMS-02: the ids of an SMS sent from a record's card or queued by an automation (app.job_payload_ok holds their shape);
 * undefined when the job carries none of them, so every other message is handed over exactly as before.
 */
export function smsMessageParts(payload: Record<string, unknown>): SmsParts | undefined {
  const { template_id: template, deal_id: deal, sent_by_user_id: sentBy, automation_id: automation } = payload;
  if (sentBy === undefined && automation === undefined && deal === undefined) return undefined;
  return {
    templateId: isId(template) ? template : null,
    dealId: isId(deal) ? deal : null,
    sentByUserId: isId(sentBy) ? sentBy : null,
    automationId: isId(automation) ? automation : null,
  };
}

function target(job: ClaimedJob) {
  const channel = job.payload.channel;
  const lead = job.payload.lead_id;
  const contact = job.payload.contact_id;
  const given = job.payload.message_type;
  if (!isMessageChannel(channel)) return null;
  // CNS-07: a job queued before types existed has none and counts as marketing, as in the database's send check
  if (given !== undefined && !isMessageType(given)) return null;
  const messageType = given ?? null;
  const email = channel === "email" ? recordEmailParts(job.payload) : undefined;
  const sms = channel === "sms" ? smsMessageParts(job.payload) : undefined;
  const kind = { channel, messageType, purpose: messagePurpose(messageType), ...(email ? { email } : {}), ...(sms ? { sms } : {}) };
  // SMS-01b: a sender-number check's code (sms, verification_code, nothing a record carries; app.job_payload_ok)
  const check = job.payload.sender_check_id;
  if (typeof check === "string" && lead === undefined && contact === undefined) {
    if (channel !== "sms" || messageType !== "verification_code") return null;
    return { ...kind, recordType: "sender_check" as const, recordId: check };
  }
  if (typeof lead === "string" && contact === undefined) return { ...kind, recordType: "lead" as const, recordId: lead };
  if (typeof contact === "string" && lead === undefined) return { ...kind, recordType: "contact" as const, recordId: contact };
  return null;
}

/**
 * The message.send handler (OPS-04). Before every send it asks the database ONE question, public.job_message_may_send,
 * which checks the business's pause (HEB-09, app.customer_sending_paused) and the address's consent
 * (CNS-07: a marketing message needs a recorded grant and no opt-out; a service message type is refused only on the
 * blocklist or an erasure block; cannot check = no), a business that cannot write, an event time that passed, a gone record
 * and a missing address. On "no" the database has already ended the job as refused with its reason, or, during a pause
 * of under 24 hours (owner (52) ג, answer `retry: true`), queued it again uncounted; either way nothing is sent now. A
 * malformed answer is a failed try, never a send.
 * MSG-01: the provider is the job's channel's (providerFor, select.ts). The worker claims only jobs of channels that
 * have a provider (claim_jobs' p_channels), so a job of an unconfigured channel waits in the queue, unclaimed and
 * uncounted. The no-provider branch below is only a safety net (a job claimed some other way): a failed try before the
 * database is asked (nothing is checked or recorded), never a send through another channel's provider.
 */
export function createSendHandler(deps: {
  maySend: MaySendCall;
  providerFor: (channel: MessageChannel) => MessagingProvider | null | undefined;
  // SMS-05: asked only for a provider that composes (InforU), after the send check said yes
  compose?: ComposeCall;
  // owner (326) ב: public.sms_quota_return, for an SMS the provider says never reached it
  returnQuota?: ComposeCall;
  // EML-01: public.email_job_compose and public.email_quota_return (service_role, the live lease only)
  composeEmail?: ComposeCall;
  returnEmailQuota?: ComposeCall;
  // owner (783) א: the inbound domain while the deployment takes inbound email (replies come back to us), else null
  replyDomain?: () => string | null;
  // EML-01: a file of the email, read at the path the composer answered (base64), null when it cannot be read now
  // the time it may take is bounded by timeoutMs (what is left of the email's EMAIL_ATTACHMENT_READS_MS)
  loadAttachment?: (ref: EmailAttachmentRef, job: ClaimedJob, timeoutMs: number) => Promise<string | null>;
  // EML-01 delta review (1): the time left for this job, the lesser of its lease and the run (ms), null = unknown
  timeLeftMs?: (job: ClaimedJob) => number | null;
  // SMS-05c: whether marketing SMS may go out (SMS_MARKETING_ENABLED=on); not given = off
  smsMarketingOn?: () => boolean;
  // WA-03 outbound: public.whatsapp_job_compose (service_role, the live lease only) and the token opened in memory (INT-02;
  // null = it cannot be read now: nothing is sent, the job ends failed and its charge is given back)
  composeWhatsApp?: ComposeCall;
  openWhatsAppToken?: (sealed: ComposedWhatsAppSealed, job: ClaimedJob) => string | null;
  now?: () => number;
}): JobHandler {
  const now = deps.now ?? Date.now;
  return async (job) => {
    const to = target(job);
    if (!to) return { status: "failed", error: "payload", final: true };
    const provider = deps.providerFor(to.channel);
    if (!provider || provider.channel !== to.channel) return { status: "failed", error: "no provider for channel" };
    // SMS-05c (owner (431)): a marketing SMS while marketing SMS are off ends here, before the send check, so nothing is
    // counted (no day usage, no monthly SMS quota), composed, minted or sent, and InforU is never asked. The job ends
    // refused with its code kept on the queue (the card's list shows it as not sent). Accepted: with no send check there is
    // no public.messages row, so no timeline line and no sender notice (both need the send check, which counts the SMS,
    // and giving that count back needs the composer's stamp; changing that needs a migration).
    if (to.channel === "sms" && to.purpose === "marketing" && !(deps.smsMarketingOn?.() ?? false)) {
      return { status: "failed", error: `refused ${MARKETING_SMS_OFF_CODE}`, final: true, receipt: { provider: null, errorCode: MARKETING_SMS_OFF_CODE } };
    }
    // EML-01 delta review (1): an email that may not finish within its lease or the run is handed back uncounted before the
    // send check (nothing counted, nothing minted), so it is never cut off mid-upload
    if (provider.composes && to.channel === "email" && deps.timeLeftMs) {
      const count = emailAttachmentCount(job.payload);
      const worst = emailWorstCaseMs(count, provider.worstCaseMs ? provider.worstCaseMs(count) : 40_000);
      if (handBackForTime(deps.timeLeftMs(job), worst)) return { status: "yield" };
    }
    const answer = parseAnswer(await deps.maySend(job));
    if (!answer) return { status: "failed", error: "send check answered nothing" };
    if (!answer.may_send) return { status: "ended", reason: answer.reason };
    let content: ComposedSms | undefined;
    let emailContent: LoadedEmail | undefined;
    let whatsappContent: ComposedWhatsApp | undefined;
    if (provider.composes && to.channel === "whatsapp") {
      // WA-03 outbound: the number, the business's connection and what to send come from the database, for this lease only;
      // the wallet was charged there. A refusal ends the job as the SMS composer's does (a recorded failure gives the
      // charge back); the waits are tried again.
      if (!deps.composeWhatsApp || !deps.openWhatsAppToken) return { status: "failed", error: "no composer for channel" };
      const composed = parseComposedWhatsApp(await deps.composeWhatsApp(job));
      if (!composed) return { status: "failed", error: "composer answered nothing" };
      if (!composed.ok) {
        if (composed.code === "stale") return { status: "failed", error: "stale lease" };
        if (RETRY_REFUSALS.has(composed.code)) return { status: "failed", error: `waiting ${composed.code}` };
        return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
      }
      const token = deps.openWhatsAppToken(composed.content, job);
      if (token === null) {
        return { status: "failed", error: "refused secret_unreadable", final: true, receipt: { provider: null, errorCode: "secret_unreadable" } };
      }
      // the sealed token and the connection id stay here: only the opened token goes to the adapter
      const c = composed.content;
      whatsappContent =
        c.kind === "text"
          ? { kind: "text", to: c.to, phoneNumberId: c.phoneNumberId, token, text: c.text }
          : {
              kind: "template",
              to: c.to,
              phoneNumberId: c.phoneNumberId,
              token,
              templateName: c.templateName,
              language: c.language,
              variables: c.variables,
              ...(c.buttonUrlSuffix ? { buttonUrlSuffix: c.buttonUrlSuffix } : {}),
            };
    } else if (provider.composes && to.channel === "email") {
      // EML-01: the address, the subject, the text, the reply-to and the files come from the database, for this lease only;
      // a refusal ends the job as the SMS composer's does
      if (!deps.composeEmail || !deps.loadAttachment) return { status: "failed", error: "no composer for channel" };
      const composed = parseComposedEmail(await deps.composeEmail(job), deps.replyDomain?.() ?? null, undefined, job.organization_id ?? null);
      if (!composed) return { status: "failed", error: "composer answered nothing" };
      if (!composed.ok) {
        if (composed.code === "stale") return { status: "failed", error: "stale lease" };
        if (RETRY_REFUSALS.has(composed.code)) return { status: "failed", error: `waiting ${composed.code}` };
        return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
      }
      const files: LoadedEmail["attachments"] = [];
      // every file of the email read within EMAIL_ATTACHMENT_READS_MS together
      const readsEnd = now() + EMAIL_ATTACHMENT_READS_MS;
      for (const ref of composed.content.attachments) {
        const left = readsEnd - now();
        if (left <= 0) return { status: "failed", error: "attachment unavailable" };
        const bytes = await deps.loadAttachment(ref, job, left);
        // a file that cannot be read now: nothing is sent, the job is tried again (the count stays: it was not refused)
        if (bytes === null) return { status: "failed", error: "attachment unavailable" };
        files.push({ name: ref.name, type: ref.type, content: bytes });
      }
      emailContent = { ...composed.content, attachments: files };
    } else if (provider.composes) {
      // SMS-05: the number, the sender and the text come from the database, for this lease only; a refusal ends the job
      // (no provider was asked: provider null, the composer's code kept on the message)
      if (to.channel !== "sms" || !deps.compose) return { status: "failed", error: "no composer for channel" };
      const composed = parseComposed(await deps.compose(job));
      if (!composed) return { status: "failed", error: "composer answered nothing" };
      if (!composed.ok) {
        if (composed.code === "stale") return { status: "failed", error: "stale lease" };
        // SMS-05 review (3): a paused business or a missing site address waits; the job is tried again later
        if (RETRY_REFUSALS.has(composed.code)) return { status: "failed", error: `waiting ${composed.code}` };
        return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
      }
      content = composed.content;
    }
    const result = await provider.send({
      jobId: job.id,
      organizationId: job.organization_id,
      ...to,
      ...(content ? { content } : {}),
      ...(emailContent ? { emailContent } : {}),
      ...(whatsappContent ? { whatsappContent } : {}),
    });
    // MSG-03: the provider's code with its message id (sent) or its error code (failed) go back to the queue, which
    // records the message; the database drops a value of the wrong shape
    if (result.ok) return { status: "done", receipt: { provider: provider.name, providerMessageId: result.providerId } };
    // owner (326) ב: a message that never reached the provider gives its SMS count back (a later try is counted again);
    // a failure to give it back never changes the job's outcome
    if (result.notSent && to.channel === "sms" && deps.returnQuota) await deps.returnQuota(job).catch(() => undefined);
    if (result.notSent && to.channel === "email" && provider.composes && deps.returnEmailQuota) await deps.returnEmailQuota(job).catch(() => undefined);
    return {
      status: "failed",
      error: result.error,
      final: result.final,
      receipt: { provider: provider.name, ...(typeof result.code === "string" ? { errorCode: result.code } : {}) },
    };
  };
}
