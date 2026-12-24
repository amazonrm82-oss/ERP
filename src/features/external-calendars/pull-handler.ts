// GAP-07 (owner (825) א; CLAUDE.md hard rule 5): the OPS-04 handler of calendar.pull, one read of a person's external
// calendar. Pure of the database and the network: public.external_calendar_claim and public.external_calendar_record
// (service_role, the job's live lease), the address opener (INT-02), the reader (API-04's rules) and the ICS parser. The
// record judges every event again before it keeps it. Nothing is ever written to the calendar's provider.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import type { FetchResult } from "./fetch";
import { parseIcs, type BusyEvent } from "./ics";

export type CalendarClaim = { calendarId: string; userId: string; timeZone: string; secret: string };
// unread (owner (876) ב): events skipped because their time zone could not be worked out
export type CalendarRecordInput = { outcome: "ok"; events: BusyEvent[]; truncated: boolean; unread: number } | { outcome: "failed"; code: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z_]{1,40}$/;

export function parseCalendarClaim(data: unknown): CalendarClaim | { refused: string } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  const { calendar_id, user_id, time_zone, secret } = r;
  if (typeof calendar_id !== "string" || !UUID.test(calendar_id) || typeof user_id !== "string" || !UUID.test(user_id)) return null;
  if (typeof time_zone !== "string" || time_zone.length > 64 || typeof secret !== "string" || secret === "") return null;
  return { calendarId: calendar_id, userId: user_id, timeZone: time_zone, secret };
}

function parseRecorded(data: unknown): { status: string } | { refused: string } | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return { refused: r.refused };
  if (typeof r.status === "string") return { status: r.status };
  return null;
}

async function finish(record: () => Promise<unknown>) {
  const answer = parseRecorded(await record());
  if (!answer) return { status: "failed" as const, error: "record answered an unexpected shape" };
  if ("refused" in answer) return { status: "failed" as const, error: `refused ${answer.refused}` };
  return { status: "done" as const };
}

let parseQueue: Promise<unknown> = Promise.resolve();

/** Runs one parse after every parse queued before it in this process, after a turn of the event loop. */
export function parseInTurn<T>(work: () => T): Promise<T> {
  const next = parseQueue.then(
    () =>
      new Promise<T>((resolve, reject) =>
        setImmediate(() => {
          try {
            resolve(work());
          } catch (error) {
            reject(error);
          }
        }),
      ),
  );
  parseQueue = next.catch(() => undefined);
  return next;
}

export function createCalendarPullHandler(deps: {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, input: CalendarRecordInput) => Promise<unknown>;
  open: (envelope: string, context: { organizationId: string; calendarId: string; userId: string }) => string | null;
  fetch: (url: string) => Promise<FetchResult>;
  now?: () => Date;
}): JobHandler {
  return async (job) => {
    const claimed = parseCalendarClaim(await deps.claim(job));
    if (!claimed) return { status: "failed", error: "claim answered an unexpected shape" };
    if ("refused" in claimed) {
      if (claimed.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "done" };
    }
    const url = deps.open(claimed.secret, { organizationId: job.organization_id, calendarId: claimed.calendarId, userId: claimed.userId });
    if (url === null) return finish(() => deps.record(job, { outcome: "failed", code: "secret_unreadable" }));
    let fetched: FetchResult;
    try {
      fetched = await deps.fetch(url);
    } catch {
      fetched = { ok: false, code: "connect_failed" };
    }
    if (!fetched.ok) {
      const code = fetched.code;
      return finish(() => deps.record(job, { outcome: "failed", code }));
    }
    // parses run one after another (reads may overlap): each is bounded (ICS_LIMITS.workTotal, workMs) and goes back
    // to the event loop before it starts, so other work and sibling reads get their turn between two parses
    const parsed = await parseInTurn(() => parseIcs(fetched.body, { now: deps.now ? deps.now() : new Date(), zone: claimed.timeZone }));
    if (!parsed.ok) {
      const code = parsed.code;
      return finish(() => deps.record(job, { outcome: "failed", code }));
    }
    return finish(() => deps.record(job, { outcome: "ok", events: parsed.events, truncated: parsed.truncated, unread: parsed.unread }));
  };
}
