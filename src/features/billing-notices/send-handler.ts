// BIL-09 (owner (511) א): the OPS-04 handler of billing.notice. Pure of the database: it gets the composer
// (public.billing_notice_compose, service_role, on the job's live lease) and the email channel's provider, and sends the fixed
// service text. Every check lives in the composer (the request still the customer's failed try, the business not deleted,
// the person still its active owner with a plain address); a refusal sends nothing and ends the job. The queue holds ids and
// a kind only.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";
import type { MessagingProvider } from "@/features/messaging/providers/types";
import { paths } from "@/lib/paths";

import { BILLING_NOTICE_KINDS, buildBillingNoticeEmail, type BillingNoticeKind } from "./email";

export type BillingNoticeComposed =
  | { ok: true; to: string; firstName: string | null; businessName: string; kind: BillingNoticeKind; amountAgorot: number; day: string }
  | { ok: false; code: string };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseBillingNoticeComposed(data: unknown): BillingNoticeComposed | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || typeof r.business_name !== "string") return null;
  const first = r.first_name;
  if (first !== null && first !== undefined && typeof first !== "string") return null;
  if (!(BILLING_NOTICE_KINDS as readonly unknown[]).includes(r.kind)) return null;
  if (typeof r.amount_agorot !== "number" || !Number.isInteger(r.amount_agorot)) return null;
  if (typeof r.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) return null;
  return {
    ok: true,
    to: r.to,
    firstName: typeof first === "string" ? first : null,
    businessName: r.business_name,
    kind: r.kind as BillingNoticeKind,
    amountAgorot: r.amount_agorot,
    day: r.day,
  };
}

export function createBillingNoticeHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  provider: MessagingProvider;
  siteOrigin: () => string;
}): JobHandler {
  return async (job) => {
    const origin = deps.siteOrigin();
    if (!/^https?:\/\/[^\s/]+$/.test(origin)) return { status: "failed", error: "site url missing" };
    if (!UUID.test(job.organization_id)) return { status: "failed", error: "bad job", final: true, receipt: { provider: null, errorCode: "invalid" } };
    const composed = parseBillingNoticeComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    if (!composed.ok) {
      if (composed.code === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
    }
    const email = buildBillingNoticeEmail({
      kind: composed.kind,
      firstName: composed.firstName,
      businessName: composed.businessName,
      amountAgorot: composed.amountAgorot,
      day: composed.day,
      planLink: `${origin}${paths.settingsPlan(job.organization_id)}`,
    });
    if (!email) return { status: "failed", error: "bad billing notice", final: true, receipt: { provider: null, errorCode: "bad_email" } };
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
        fromName: "מקסוז",
        subject: email.subject,
        text: email.text,
        replyTo: null,
        listUnsubscribe: null,
        links: email.links,
        attachments: [],
      },
    });
    if (result.ok) return { status: "done", receipt: { provider: deps.provider.name, providerMessageId: result.providerId } };
    return { status: "failed", error: result.error, final: result.final === true, receipt: { provider: deps.provider.name, errorCode: result.code } };
  };
}
