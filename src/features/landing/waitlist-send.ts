// LND-13's sender (owner (491) א): the OPS-04 handler of waitlist.send, the one email to an address of the landing page's
// "notify me" list. Pure of the database: it gets the composer (public.waitlist_job_compose, service_role, on the job's live
// lease), the call that records the provider's answer (public.waitlist_job_sent) and the email channel's provider. Every check
// lives in the composer (the row is this job's, not sent or unsubscribed, the plan still available, the consent and the
// address); a refusal sends nothing and ends the job. The queue holds the row's id only; the job names no business, so it has
// its own claim (public.waitlist_claim_jobs) and its own parser here (parseClaimed requires a business).

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";
import type { MessagingProvider } from "@/features/messaging/providers/types";
import { emailSiteOriginOk } from "@/lib/email-site-origin";

import { buildWaitlistEmail, parseWaitlistComposed } from "./waitlist-email";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Parses public.waitlist_claim_jobs' answer ([{id, lease, kind, payload: {waitlist_id}, attempt}]); anything malformed is
 * left out (it stays claimed until its lease runs out). The jobs come back in the runner's shape with an empty business.
 */
export function parseWaitlistClaimed(data: unknown): ClaimedJob[] {
  if (!Array.isArray(data)) return [];
  const out: ClaimedJob[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== "string" || !UUID.test(r.id) || typeof r.lease !== "string" || !UUID.test(r.lease)) continue;
    if (r.kind !== "waitlist.send" || !r.payload || typeof r.payload !== "object" || Array.isArray(r.payload)) continue;
    const payload = r.payload as Record<string, unknown>;
    if (Object.keys(payload).length !== 1 || typeof payload.waitlist_id !== "string" || !UUID.test(payload.waitlist_id)) continue;
    out.push({
      id: r.id,
      lease: r.lease,
      kind: "waitlist.send",
      organization_id: "",
      payload: { waitlist_id: payload.waitlist_id },
      attempt: typeof r.attempt === "number" ? r.attempt : 0,
    });
  }
  return out;
}

export function createWaitlistHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  /** sent = the provider answered sent; false = a final failure (the row ends with the provider's code) */
  record: (job: ClaimedJob, sent: boolean, code: string | null) => Promise<unknown>;
  provider: MessagingProvider;
  siteOrigin: () => string;
}): JobHandler {
  return async (job) => {
    const origin = deps.siteOrigin();
    if (!emailSiteOriginOk(origin)) return { status: "failed", error: "site url missing" };
    const waitlistId = typeof job.payload.waitlist_id === "string" ? job.payload.waitlist_id : "";
    if (job.kind !== "waitlist.send" || !UUID.test(waitlistId)) {
      return { status: "failed", error: "bad job", final: true, receipt: { provider: null, errorCode: "invalid" } };
    }
    const composed = parseWaitlistComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    if (!composed.ok) {
      if (composed.code === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.code}`, final: true, receipt: { provider: null, errorCode: composed.code } };
    }
    const email = buildWaitlistEmail({ origin, planKey: composed.planKey, planName: composed.planName, stopToken: composed.stopToken });
    if (!email) return { status: "failed", error: "bad waitlist email", final: true, receipt: { provider: null, errorCode: "bad_email" } };
    const result = await deps.provider.send({
      jobId: job.id,
      organizationId: "",
      channel: "email",
      messageType: null,
      purpose: "marketing",
      recordType: "waitlist",
      recordId: waitlistId,
      emailContent: {
        to: composed.to,
        fromName: "מקסוז",
        subject: email.subject,
        text: email.text,
        replyTo: null,
        // RFC 8058: a mail program's one-click unsubscribe posts here
        listUnsubscribe: email.listUnsubscribe,
        links: email.links,
        attachments: [],
      },
    });
    if (result.ok) {
      // sent_at only after the provider answered sent. If this record AND finish_job both fail, the job is claimed again once its
      // lease runs out and the email may go a second time (at least once, like every other kind; Resend's idempotency key,
      // the job id, usually stops the repeat within 24 hours)
      try {
        await deps.record(job, true, null);
      } catch {
        // the job still ends done; the cleanup ends a row whose job is done without sent_at
      }
      return { status: "done", receipt: { provider: deps.provider.name, providerMessageId: result.providerId } };
    }
    if (result.final === true) {
      try {
        await deps.record(job, false, result.code ?? "failed");
      } catch {
        // the cleanup ends the row once the job is dead
      }
    }
    return { status: "failed", error: result.error, final: result.final === true, receipt: { provider: deps.provider.name, errorCode: result.code } };
  };
}
