// CHN-03 (owner (829) ב): the OPS-04 handler of accountant.invite. Pure of the database: it gets the composer
// (public.accountant_invite_compose, service_role, on the job's live lease) and the email channel's provider, and sends the
// fixed invitation text. Every check lives in the composer (the grant still pending and not expired, the business writable,
// the person who asked still its owner); a refusal sends nothing and ends the job. The queue holds ids only.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";
import type { MessagingProvider } from "@/features/messaging/providers/types";

import { buildAccountantInviteEmail } from "./invite-email";
import { accountantHomePath } from "./paths";

export type AccountantInviteComposed =
  | { ok: true; to: string; businessName: string; expiresAt: string }
  | { ok: false; code: string };

const CODE = /^[a-z_]{1,40}$/;

export function parseAccountantInviteComposed(data: unknown): AccountantInviteComposed | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || typeof r.business_name !== "string" || typeof r.expires_at !== "string") return null;
  return { ok: true, to: r.to, businessName: r.business_name, expiresAt: r.expires_at };
}

export function createAccountantInviteHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  provider: MessagingProvider;
  siteOrigin: () => string;
}): JobHandler {
  return async (job) => {
    const origin = deps.siteOrigin();
    if (!/^https?:\/\/[^\s/]+$/.test(origin)) return { status: "failed", error: "site url missing" };
    const composed = parseAccountantInviteComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    if (!composed.ok) {
      if (composed.code === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
    }
    const email = buildAccountantInviteEmail({ businessName: composed.businessName, expiresAt: composed.expiresAt, link: `${origin}${accountantHomePath}` });
    if (!email) return { status: "failed", error: "bad invitation", final: true, receipt: { provider: null, errorCode: "bad_invitation" } };
    const result = await deps.provider.send({
      jobId: job.id,
      organizationId: job.organization_id,
      channel: "email",
      messageType: null,
      purpose: "service",
      recordType: "invitation",
      recordId: typeof job.payload.access_id === "string" ? job.payload.access_id : "",
      emailContent: {
        to: composed.to,
        fromName: composed.businessName,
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
