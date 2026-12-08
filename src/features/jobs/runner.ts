import { logEvent } from "@/lib/log";

import { redactJobError, type ClaimedJob, type JobRegistry, parseClaimed, type ProviderReceipt } from "./registry";

/** What public.finish_job answered; null when the call itself failed. */
export type FinishAnswer = "done" | "failed" | "dead" | "released" | "stale" | null;

/** The two queue calls the runner makes (public.claim_jobs and public.finish_job, service_role only). */
export type QueueCalls = {
  claim(kinds: string[], limit: number): Promise<unknown>;
  finish(
    job: { id: string; lease: string },
    report: { ok: boolean; error: string | null; final: boolean; started: boolean; receipt?: ProviderReceipt },
  ): Promise<FinishAnswer>;
};

/**
 * unconfirmed = a job whose outcome the queue did not take (finish_job failed or answered stale): after a send this
 * means the message may go out again when the job is claimed again, so each one is logged.
 */
export type RunSummary = { claimed: number; done: number; failed: number; ended: number; released: number; unconfirmed: number };

/** One redacted line (OPS-06 structured): what, the job id, kind, business and the answer only, never the payload or an error text. */
export type RunLogEntry = { what: string; job_id: string; kind: string; org_id: string; answer: string };
export type RunLog = (entry: RunLogEntry) => void;

const defaultLog: RunLog = (entry) => logEvent("error", "jobs.finish_not_recorded", entry);

/**
 * Claims batches of the registered kinds and runs each job's handler, one job at a time, until the queue is empty or the
 * time budget is spent. Jobs claimed but not started when the budget runs out are handed back at once (finish_job with
 * started = false: queued again, the attempt not counted), so they never go dead untried. A handler that throws counts
 * as a failed try.
 */
export async function runJobs(
  calls: QueueCalls,
  registry: JobRegistry,
  // API-04: concurrent = a claimed batch is handled side by side (Promise.allSettled); the budget is judged per batch
  options: { batch?: number; budgetMs?: number; now?: () => number; log?: RunLog; concurrent?: boolean } = {},
): Promise<RunSummary> {
  const summary: RunSummary = { claimed: 0, done: 0, failed: 0, ended: 0, released: 0, unconfirmed: 0 };
  if (registry.kinds.length === 0) return summary;
  const now = options.now ?? Date.now;
  const log = options.log ?? defaultLog;
  const deadline = now() + (options.budgetMs ?? 40_000);
  const batch = options.batch ?? 20;

  const report = async (
    job: ClaimedJob,
    ok: boolean,
    error: string | null,
    final: boolean,
    expected: FinishAnswer[],
    what: string,
    receipt?: ProviderReceipt,
  ) => {
    let answer: FinishAnswer;
    try {
      answer = await calls.finish(job, receipt ? { ok, error, final, started: true, receipt } : { ok, error, final, started: true });
    } catch {
      answer = null;
    }
    if (!expected.includes(answer)) {
      summary.unconfirmed += 1;
      log({ what, job_id: job.id, kind: job.kind, org_id: job.organization_id, answer: answer ?? "error" });
    }
  };

  const handle = async (job: ClaimedJob): Promise<void> => {
    const handler = registry.handlerFor(job.kind);
    if (!handler) {
      await report(job, false, "no handler", false, ["failed", "dead"], "failure");
      summary.failed += 1;
      return;
    }
    try {
      const outcome = await handler(job);
      if (outcome.status === "done") {
        summary.done += 1;
        await report(job, true, null, false, ["done"], "success", outcome.receipt);
      } else if (outcome.status === "failed") {
        summary.failed += 1;
        await report(job, false, redactJobError(outcome.error), outcome.final === true, ["failed", "dead"], "failure", outcome.receipt);
      } else if (outcome.status === "yield") {
        // IMP-04: the handler saved its progress and stopped at its time budget; handed back uncounted, so the next run
        // goes on from there (finish_job with started = false)
        let answer: FinishAnswer = null;
        try {
          answer = await calls.finish(job, { ok: false, error: null, final: false, started: false });
        } catch {
          answer = null;
        }
        if (answer === "released") summary.released += 1;
        else {
          summary.unconfirmed += 1;
          log({ what: "hand-back", job_id: job.id, kind: job.kind, org_id: job.organization_id, answer: answer ?? "error" });
        }
      } else {
        summary.ended += 1;
      }
    } catch (error) {
      summary.failed += 1;
      await report(job, false, redactJobError(error), false, ["failed", "dead"], "failure");
    }
  };

  while (now() < deadline) {
    const jobs = parseClaimed(await calls.claim(registry.kinds, batch));
    if (jobs.length === 0) break;
    summary.claimed += jobs.length;
    if (options.concurrent) {
      await Promise.allSettled(jobs.map((job) => handle(job)));
      if (jobs.length < batch) break;
      continue;
    }
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      if (now() >= deadline) {
        for (const left of jobs.slice(i)) {
          let answer: FinishAnswer = null;
          try {
            answer = await calls.finish(left, { ok: false, error: null, final: false, started: false });
          } catch {
            answer = null;
          }
          if (answer === "released") summary.released += 1;
          else log({ what: "hand-back", job_id: left.id, kind: left.kind, org_id: left.organization_id, answer: answer ?? "error" });
        }
        return summary;
      }
      await handle(job);
    }
    if (jobs.length < batch) break;
  }
  return summary;
}
