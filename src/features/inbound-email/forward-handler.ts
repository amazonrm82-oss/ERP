// Owner (783) א: the OPS-04 handler of email.forward. Pure of the database: it gets the composer
// (public.email_forward_compose, service_role, on the job's live lease) and the email channel's provider, and sends the
// customer's stored reply to the person's own mailbox. Every check lives in the composer (the job, the business, the stored
// reply, the record still live, the person still an active member who reads it, a plain address); a refusal sends nothing
// and ends the job. The queue holds ids only; addresses and text are never logged.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";
import type { MessagingProvider } from "@/features/messaging/providers/types";
import { paths } from "@/lib/paths";

import { buildForwardEmail } from "./forward-email";

export type ForwardComposed =
  | {
      ok: true;
      to: string;
      businessName: string;
      recordKind: "lead" | "contact";
      recordId: string;
      recordName: string;
      subject: string | null;
      text: string;
      senderVerified: boolean;
      /** (807) ב: false when the reply was not kept on the record */
      stored: boolean;
      /** (808) ג: the customer's plain address, the forward's Reply-To; null = none */
      replyTo: string | null;
      /** (808) ג: the person's own bcc- local part, or null */
      bccLocalPart: string | null;
    }
  | { ok: false; code: string };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ADDRESS = /^[^@\s,;<>"'\\()]+@[^@\s,;<>"'\\()]+\.[^@\s,;<>"'\\().]+$/;

export function parseForwardComposed(data: unknown): ForwardComposed | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || r.to.length > 254 || !ADDRESS.test(r.to)) return null;
  if (typeof r.business_name !== "string" || typeof r.record_name !== "string" || typeof r.text !== "string") return null;
  if (r.record_kind !== "lead" && r.record_kind !== "contact") return null;
  if (typeof r.record_id !== "string" || !UUID.test(r.record_id)) return null;
  if (r.subject !== null && typeof r.subject !== "string") return null;
  if (typeof r.sender_verified !== "boolean") return null;
  // 021559's fields; a composer of 021548 (no `stored`) answered only stored replies
  const stored = r.stored === undefined ? true : r.stored;
  if (typeof stored !== "boolean") return null;
  const replyTo = r.reply_to ?? null;
  if (replyTo !== null && (typeof replyTo !== "string" || replyTo.length > 254 || !ADDRESS.test(replyTo))) return null;
  const bcc = r.bcc_local_part ?? null;
  if (bcc !== null && (typeof bcc !== "string" || !/^bcc-[0-9a-f]{32}$/.test(bcc))) return null;
  return {
    ok: true,
    to: r.to,
    businessName: r.business_name,
    recordKind: r.record_kind,
    recordId: r.record_id,
    recordName: r.record_name,
    subject: r.subject,
    text: r.text,
    senderVerified: r.sender_verified,
    stored,
    replyTo,
    bccLocalPart: bcc,
  };
}

export function createForwardHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  provider: MessagingProvider;
  siteOrigin: () => string;
  /** (808) ג: INBOUND_EMAIL_DOMAIN, for the person's BCC address in the last line (null = the line without it) */
  inboundDomain?: () => string | null;
}): JobHandler {
  return async (job) => {
    const origin = deps.siteOrigin();
    if (!/^https?:\/\/[^\s/]+$/.test(origin)) return { status: "failed", error: "site url missing" };
    const composed = parseForwardComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    if (!composed.ok) {
      if (composed.code === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
    }
    const page = composed.recordKind === "lead" ? paths.lead(job.organization_id, composed.recordId) : paths.contact(job.organization_id, composed.recordId);
    const email = buildForwardEmail({
      businessName: composed.businessName,
      recordKind: composed.recordKind,
      recordName: composed.recordName,
      subject: composed.subject,
      text: composed.text,
      senderVerified: composed.senderVerified,
      link: `${origin}${page}`,
      stored: composed.stored,
      bccAddress: (() => {
        const domain = deps.inboundDomain?.() ?? null;
        return composed.bccLocalPart && domain ? `${composed.bccLocalPart}@${domain}` : null;
      })(),
    });
    if (!email) return { status: "failed", error: "bad forward", final: true, receipt: { provider: null, errorCode: "bad_forward" } };
    const result = await deps.provider.send({
      jobId: job.id,
      organizationId: job.organization_id,
      channel: "email",
      messageType: null,
      purpose: "service",
      recordType: "user",
      recordId: typeof job.payload.user_id === "string" ? job.payload.user_id : "",
      emailContent: {
        to: composed.to,
        fromName: composed.businessName,
        subject: email.subject,
        text: email.text,
        // (808) ג: the customer's address, so the person answers straight from their mailbox
        replyTo: composed.replyTo,
        listUnsubscribe: null,
        links: email.links,
        attachments: [],
      },
    });
    if (result.ok) return { status: "done", receipt: { provider: deps.provider.name, providerMessageId: result.providerId } };
    return { status: "failed", error: result.error, final: result.final === true, receipt: { provider: deps.provider.name, errorCode: result.code } };
  };
}
