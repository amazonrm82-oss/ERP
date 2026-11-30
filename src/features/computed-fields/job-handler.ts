// FLD-12 (owner (540) ב, (542) ב): the OPS-04 handler of computed.refresh and computed.number. Pure of the database: it gets
// the one service_role function of the kind (public.computed_refresh_run / public.computed_number_run, on the job's live
// lease), which does one bounded batch wholly in the database and answers {status: done | more | wait} or {refused: code}.
// 'more' and 'wait' hand the job back uncounted (the function already set when it may run again); a refusal ends it.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

export type ComputedRunAnswer = { status: "done" | "more" | "wait" } | { refused: string };

const CODE = /^[a-z_]{1,40}$/;

export function parseComputedRunAnswer(data: unknown): ComputedRunAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  if (r.status === "done" || r.status === "more" || r.status === "wait") return { status: r.status };
  return null;
}

export function createComputedJobHandler(deps: { run: (job: ClaimedJob) => Promise<unknown> }): JobHandler {
  return async (job) => {
    const answer = parseComputedRunAnswer(await deps.run(job));
    if (!answer) return { status: "failed", error: "run answered an unexpected shape" };
    if ("refused" in answer) {
      // a lease that ran out: the queue hands the job out again
      if (answer.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${answer.refused}`, final: true };
    }
    if (answer.status === "done") return { status: "done" };
    return { status: "yield" };
  };
}
