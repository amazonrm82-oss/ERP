// USR-02 (owner (823) ב): the OPS-04 handler of notify.email. Pure of the database: it gets the composer
// (public.notify_email_compose, service_role, on the job's live lease) and the email channel's provider, and sends the fixed
// service text. Every check lives in the composer (the notification still there and unread, the person's switch, quiet hours
// (a wait hands the job back uncounted),
// an active member who still reads the record, a plain address); a refusal sends nothing and ends the job. The queue holds
// ids only.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";
import type { MessagingProvider } from "@/features/messaging/providers/types";

import { buildNotifyEmail, isNotifyEmailKind, NOTIFY_EMAIL_RECORD_TYPES, type NotifyEmailKind, type NotifyEmailRecordType } from "./email";

export type NotifyEmailComposed =
  | {
      ok: true;
      to: string;
      businessName: string;
      kind: NotifyEmailKind;
      recordType: NotifyEmailRecordType;
      /** owner (849) ב: the record's name or the task's title; null in sensitive mode (generic email) */
      recordName: string | null;
      linkPath: string;
    }
  | { ok: false; code: string }
  // owner (843) ב: inside quiet hours the composer handed the job back uncounted for the window's end
  | { ok: false; waiting: string };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_PART = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** exactly the paths the composer makes: /o/<org>/<leads|contacts|companies|deals>/<id> or /o/<org>/tasks */
const LINK_PATH = new RegExp(`^/o/(${UUID_PART})/(?:(?:leads|contacts|companies|deals)/${UUID_PART}|tasks)$`);

export function parseNotifyEmailComposed(data: unknown): NotifyEmailComposed | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.waiting === "string") return r.waiting === "quiet_hours" ? { ok: false, waiting: r.waiting } : null;
  if (typeof r.to !== "string" || typeof r.business_name !== "string" || typeof r.link_path !== "string") return null;
  if (!isNotifyEmailKind(r.kind)) return null;
  if (!(NOTIFY_EMAIL_RECORD_TYPES as readonly unknown[]).includes(r.record_type)) return null;
  const name = r.record_name;
  if (name !== null && name !== undefined && typeof name !== "string") return null;
  if (!LINK_PATH.test(r.link_path)) return null;
  return {
    ok: true,
    to: r.to,
    businessName: r.business_name,
    kind: r.kind,
    recordType: r.record_type as NotifyEmailRecordType,
    recordName: typeof name === "string" ? name : null,
    linkPath: r.link_path,
  };
}

export function createNotifyEmailHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  provider: MessagingProvider;
  siteOrigin: () => string;
}): JobHandler {
  return async (job) => {
    const origin = deps.siteOrigin();
    if (!/^https?:\/\/[^\s/]+$/.test(origin)) return { status: "failed", error: "site url missing" };
    if (!UUID.test(job.organization_id)) return { status: "failed", error: "bad job", final: true, receipt: { provider: null, errorCode: "invalid" } };
    const composed = parseNotifyEmailComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    // the composer already put the job back in the queue, uncounted, for the end of the person's quiet hours
    if (!composed.ok && "waiting" in composed) return { status: "ended", reason: `waiting ${composed.waiting}` };
    if (!composed.ok) {
      if (composed.code === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
    }
    // the link names this job's own business only
    if (composed.linkPath.split("/")[2] !== job.organization_id) {
      return { status: "failed", error: "bad link", final: true, receipt: { provider: null, errorCode: "invalid" } };
    }
    const email = buildNotifyEmail({
      kind: composed.kind,
      businessName: composed.businessName,
      recordType: composed.recordType,
      recordName: composed.recordName,
      link: `${origin}${composed.linkPath}`,
    });
    if (!email) return { status: "failed", error: "bad notification email", final: true, receipt: { provider: null, errorCode: "bad_email" } };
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
