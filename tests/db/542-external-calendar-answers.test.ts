import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

// GAP-07 owner answers of 24 December 2026 (migration 021634):
// (873) ב only a person who can write adds a calendar (never a viewer or a support session); a viewer's calendars are not
//       read and do not count.
// (874) ב after 7 days without a good read the busy time stops counting, the person is told once, and it counts again
//       after the next good read.
// (876) ב the reader skips and counts events whose time zone cannot be worked out; the record keeps the count.

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

type U = { id: string; email: string };

const add = (user: string, org: string, label = "יומן") =>
  asUser(user, async (q) => (await one<{ id: string }>(q, "select public.external_calendar_add($1, $2, $3, 'calendar.google.com', $4) as id", [org, randomUUID(), label, ENVELOPE])).id);

const workerSeen = () => asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'calendar.pull'"));
const queue = () => asAdmin((q) => q("select app.queue_external_calendar_pulls()"));

const claimFor = async (calendarId: string) => {
  const job = await asAdmin((q) => one<{ id: string }>(q, "select job_id as id from public.external_calendars where id = $1", [calendarId]));
  expect(job.id).toBeTruthy();
  await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [job.id]));
  const rows = await asService(async (q) => (await one<{ r: Array<{ id: string; lease: string }> }>(q, "select public.claim_jobs(array['calendar.pull'], 100) as r")).r);
  const claimed = rows.find((r) => r.id === job.id)!;
  expect(claimed).toBeTruthy();
  return {
    claim: () => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.external_calendar_claim($1, $2) as r", [claimed.id, claimed.lease])).r),
    record: (outcome: string, events: unknown = null, code: string | null = null) =>
      asService(
        async (q) =>
          (await one<{ r: Record<string, unknown> }>(q, "select public.external_calendar_record($1, $2, $3, $4, $5, false) as r", [claimed.id, claimed.lease, outcome, events === null ? null : JSON.stringify(events), code])).r,
      ),
  };
};

/** One full pull of a calendar that records `events` (or fails with `code`). */
const pull = async (calendarId: string, outcome: "ok" | "failed", events: unknown = null, code: string | null = null) => {
  await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null where id = $1", [calendarId]));
  await workerSeen();
  await queue();
  const run = await claimFor(calendarId);
  expect(await run.claim()).toHaveProperty("calendar_id", calendarId);
  return run.record(outcome, events, code);
};

describe("GAP-07 owner answers (873), (874), (876)", () => {
  let owner: U, rep: U, colleague: U, viewer: U;
  let org: string;
  const start = Date.now() + 2 * DAY;
  const events = [{ s: iso(start), e: iso(start + 3_600_000), a: false, t: "פגישה פרטית" }];
  const busy = (user: string, people: string[]) =>
    asUser(user, async (q) =>
      (await q<{ user_id: string; summary: string | null }>("select * from public.external_calendar_busy($1, $2, $3, $4)", [org, people, new Date(start - DAY), new Date(start + DAY)])).rows,
    );

  beforeAll(async () => {
    owner = await createUser("eca-owner");
    org = await createOrg(owner.id, "עסק תשובות היומן");
    rep = await addMember(org, owner.id, "member", "eca-rep");
    colleague = await addMember(org, owner.id, "member", "eca-colleague");
    viewer = await addMember(org, owner.id, "viewer", "eca-viewer");
  });

  it("(873) ב: a viewer cannot add a calendar", async () => {
    expect((await pgError(add(viewer.id, org))).hint).toBe("external_calendar:viewer");
    expect(await asAdmin((q) => count(q, "select 1 from public.external_calendars where user_id = $1", [viewer.id]))).toBe(0);
  });

  it("(873) ב: a member who becomes a viewer: not queued, refused by the claim, and their busy time no longer counts", async () => {
    const cal = await add(rep.id, org, "של הנציג");
    expect(await pull(cal, "ok", events)).toEqual({ status: "done", events: 1 });
    expect(await busy(colleague.id, [rep.id])).toHaveLength(1);
    expect((await busy(rep.id, [rep.id])).map((r) => r.summary)).toEqual(["פגישה פרטית"]);
    // RVW-233: others' busy time only for a person who can write (as meeting_busy); a viewer gets none
    expect(await busy(viewer.id, [rep.id])).toHaveLength(0);

    // a job queued while a member, claimed after the change
    await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null where id = $1", [cal]));
    await workerSeen();
    await queue();
    const run = await claimFor(cal);
    await asAdmin((q) => q("update public.memberships set role = 'viewer', seat_type = 'view' where organization_id = $1 and user_id = $2", [org, rep.id]));
    expect(await run.claim()).toEqual({ refused: "viewer" });
    // not queued again, and nothing counts (not even their own named events)
    await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null where id = $1", [cal]));
    await queue();
    expect(await asAdmin((q) => count(q, "select 1 from public.external_calendars where id = $1 and job_id is not null", [cal]))).toBe(0);
    expect(await busy(colleague.id, [rep.id])).toHaveLength(0);
    expect(await busy(rep.id, [rep.id])).toHaveLength(0);
    // the calendar is kept, and the viewer may still remove their own (RLS unchanged)
    expect(await asUser(rep.id, (q) => count(q, "select 1 from public.external_calendars where id = $1", [cal]))).toBe(1);

    // a writer again: it counts again
    await asAdmin((q) => q("update public.memberships set role = 'member', seat_type = 'full' where organization_id = $1 and user_id = $2", [org, rep.id]));
    expect(await busy(colleague.id, [rep.id])).toHaveLength(1);
  });

  it("(874) ב: after 7 days without a good read nothing counts; one notice per episode; a good read brings it back", async () => {
    const cal = await add(colleague.id, org, "יומן ישן");
    expect(await pull(cal, "ok", events)).toEqual({ status: "done", events: 1 });
    expect(await busy(rep.id, [colleague.id])).toHaveLength(1);
    const notices = () =>
      asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and entity_type = 'external_calendar' and entity_id = $2 and title = 'היומן החיצוני לא נקרא שבוע'", [colleague.id, cal]));

    // six days: still counts, no notice
    await asAdmin((q) => q("update public.external_calendars set last_ok_at = now() - interval '6 days', last_pulled_at = now() where id = $1", [cal]));
    await workerSeen();
    await queue();
    expect(await busy(rep.id, [colleague.id])).toHaveLength(1);
    expect(await notices()).toBe(0);

    // eight days: stops counting everywhere (others' view and the person's own named events) and tells the person once
    await asAdmin((q) => q("update public.external_calendars set last_ok_at = now() - interval '8 days', last_pulled_at = now() where id = $1", [cal]));
    expect(await busy(rep.id, [colleague.id])).toHaveLength(0);
    expect(await busy(colleague.id, [colleague.id])).toHaveLength(0);
    expect(await asAdmin(async (q) => (await one<{ empty: boolean }>(q, "select isempty(app.external_busy_of($1, $2)) as empty", [org, colleague.id])).empty)).toBe(true);
    await queue();
    expect(await notices()).toBe(1);
    const body = await asAdmin((q) => one<{ body: string }>(q, "select body from public.notifications where entity_id = $1 and title = 'היומן החיצוני לא נקרא שבוע'", [cal]));
    expect(body.body).toContain("יומן ישן");
    expect(body.body).toMatch(/לא נקרא בהצלחה מאז ב-\d{2}\/\d{2}\/\d{4}/);
    // once per episode
    await queue();
    await queue();
    expect(await notices()).toBe(1);

    // while stale, three failures do not add the daily "not updating" notice
    for (let i = 0; i < 3; i++) await pull(cal, "failed", null, "timeout");
    await asAdmin((q) => q("update public.external_calendars set last_ok_at = now() - interval '8 days' where id = $1", [cal]));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and title = 'היומן החיצוני לא מתעדכן'", [cal]))).toBe(0);

    // the next good read: counts again and clears the mark, so a later episode is told again
    expect(await pull(cal, "ok", events)).toEqual({ status: "done", events: 1 });
    expect(await busy(rep.id, [colleague.id])).toHaveLength(1);
    expect(await asAdmin(async (q) => (await one<{ s: Date | null }>(q, "select stale_notified_at as s from public.external_calendars where id = $1", [cal])).s)).toBeNull();
    await asAdmin((q) => q("update public.external_calendars set last_ok_at = now() - interval '9 days', last_pulled_at = now() where id = $1", [cal]));
    await workerSeen();
    await queue();
    expect(await notices()).toBe(2);
  });

  it("(874) ב: a never-read calendar is told 7 days after it was added; a switched-off one and a viewer's are not", async () => {
    const cal = await add(owner.id, org, "לא נקרא מעולם");
    const off = await add(owner.id, org, "כבוי");
    await asAdmin(async (q) => {
      // touch_row keeps created_at: an older calendar is written as old data
      await q("set local session_replication_role = replica");
      await q("update public.external_calendars set created_at = now() - interval '8 days', last_pulled_at = now() where id = any($1)", [[cal, off]]);
      await q("update public.external_calendars set is_active = false where id = $1", [off]);
    });
    await workerSeen();
    await queue();
    const told = (id: string) => asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and title = 'היומן החיצוני לא נקרא שבוע'", [id]));
    expect(await told(cal)).toBe(1);
    expect(await told(off)).toBe(0);
    // switched off and on again: a new episode, so it is told again while still not read
    await asUser(owner.id, (q) => q("update public.external_calendars set is_active = false where id = $1", [cal]));
    await queue();
    expect(await told(cal)).toBe(1);
    await asUser(owner.id, (q) => q("update public.external_calendars set is_active = true where id = $1", [cal]));
    expect(await asAdmin(async (q) => (await one<{ s: Date | null }>(q, "select stale_notified_at as s from public.external_calendars where id = $1", [cal])).s)).toBeNull();
    await queue();
    expect(await told(cal)).toBe(2);
    const body = await asAdmin((q) => one<{ body: string }>(q, "select body from public.notifications where entity_id = $1", [cal]));
    expect(body.body).toContain("לא נקרא בהצלחה מאז שנוסף");
  });

  it("(876) ב: the record keeps the count of unread events; the bare array of 021630 still works; a bad shape is refused", async () => {
    const cal = await add(rep.id, org, "אזורי זמן");
    expect(await pull(cal, "ok", { events, unread: 3 })).toEqual({ status: "done", events: 1 });
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select unread_events as n from public.external_calendars where id = $1", [cal])).n)).toBe(3);
    expect(await pull(cal, "ok", events)).toEqual({ status: "done", events: 1 });
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select unread_events as n from public.external_calendars where id = $1", [cal])).n)).toBe(0);
    for (const bad of [{ events, unread: -1 }, { events, unread: 1.5 }, { events, unread: "2" }, { events, unread: 200_000 }, { events, unread: 1, x: 1 }, { events }]) {
      expect(await pull(cal, "ok", bad)).toEqual({ status: "failed", code: "invalid_events" });
    }
    // a client never writes the count or the stale mark
    expect((await pgError(asUser(rep.id, (q) => q("update public.external_calendars set unread_events = 0, stale_notified_at = null where id = $1", [cal])))).code).toBe("42501");
  });
});
