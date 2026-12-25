import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

// GAP-07 (owner (825) א, 23 December 2026): a person's external calendars read from an ICS link. Up to 3 a person; the address
// arrives encrypted (INT-02) and only its envelope is kept, in a table no client reads; the event names are seen only by the
// calendar's owner; others (and booking pages, conflict warnings) see busy time only. One OPS-04 job kind, calendar.pull,
// with ids only in the queue; the worker's two functions are service_role only and work on the job's live lease.

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const ENVELOPE = `ps1.1.${"A".repeat(16)}.${"B".repeat(40)}.${"C".repeat(22)}`;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
const ALL_WEEK = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "00:00", end: "23:59" }]]));

type U = { id: string; email: string };

const add = (user: string, org: string, label = "היומן שלי", id = randomUUID()) =>
  asUser(user, async (q) => (await one<{ id: string }>(q, "select public.external_calendar_add($1, $2, $3, 'calendar.google.com', $4) as id", [org, id, label, ENVELOPE])).id);

const workerSeen = (seen: boolean) =>
  asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = case when $1 then now() else null end where kind = 'calendar.pull'", [seen]));

const claimFor = async (calendarId: string) => {
  const job = await asAdmin((q) => one<{ id: string }>(q, "select job_id as id from public.external_calendars where id = $1", [calendarId]));
  expect(job.id).toBeTruthy();
  await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [job.id]));
  const rows = await asService(async (q) => (await one<{ r: Array<{ id: string; lease: string }> }>(q, "select public.claim_jobs(array['calendar.pull'], 100) as r")).r);
  const claimed = rows.find((r) => r.id === job.id)!;
  expect(claimed).toBeTruthy();
  return {
    claim: (lease = claimed.lease) => asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.external_calendar_claim($1, $2) as r", [claimed.id, lease])).r),
    record: (outcome: string, events: unknown = null, code: string | null = null, lease = claimed.lease) =>
      asService(
        async (q) =>
          (await one<{ r: Record<string, unknown> }>(q, "select public.external_calendar_record($1, $2, $3, $4, $5, false) as r", [claimed.id, lease, outcome, events === null ? null : JSON.stringify(events), code])).r,
      ),
  };
};

describe("GAP-07: external calendars", () => {
  let owner: U, rep: U, colleague: U, outsider: U;
  let org: string, otherOrg: string;

  beforeAll(async () => {
    owner = await createUser("ext-owner");
    org = await createOrg(owner.id, "עסק היומנים");
    rep = await addMember(org, owner.id, "member", "ext-rep");
    colleague = await addMember(org, owner.id, "member", "ext-colleague");
    outsider = await createUser("ext-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
  });

  it("the job kind and its payload: exactly {calendar_id}", async () => {
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('calendar.pull', $1) as ok", [JSON.stringify(payload)])).ok);
    const kinds = await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k);
    expect(kinds).toContain("calendar.pull");
    const id = randomUUID();
    expect(await ok({ calendar_id: id })).toBe(true);
    expect(await ok({ calendar_id: id, url: "https://x" })).toBe(false);
    expect(await ok({ calendar_id: "not-a-uuid" })).toBe(false);
    expect(await ok({})).toBe(false);
  });

  it("a person adds at most 3 calendars of their own; the envelope only, in a table no client reads", async () => {
    const id = await add(rep.id, org, "פרטי");
    await add(rep.id, org, "עבודה");
    await add(rep.id, org, "משפחה");
    expect((await pgError(add(rep.id, org, "רביעי"))).hint).toBe("external_calendar:max");
    // another person's count is their own
    await add(colleague.id, org, "של עמית");
    // invalid shapes
    expect((await pgError(asUser(colleague.id, (q) => q("select public.external_calendar_add($1, $2, 'x', 'calendar.google.com', 'https://plain.example.com/a.ics')", [org, randomUUID()])))).hint).toBe(
      "external_calendar:invalid",
    );
    expect((await pgError(asUser(colleague.id, (q) => q("select public.external_calendar_add($1, $2, '', 'calendar.google.com', $3)", [org, randomUUID(), ENVELOPE])))).hint).toBe("external_calendar:invalid");
    // not a member: refused
    expect((await pgError(add(outsider.id, org))).code).toBe("42501");
    // the envelope is kept, never readable by a client
    expect(await asAdmin((q) => count(q, "select 1 from app.external_calendar_secrets where calendar_id = $1 and ciphertext = $2", [id, ENVELOPE]))).toBe(1);
    expect((await pgError(asUser(rep.id, (q) => q("select ciphertext from app.external_calendar_secrets")))).code).toBe("42501");
    expect((await pgError(asUser(rep.id, (q) => q("select busy from app.external_calendar_busy")))).code).toBe("42501");
    // a client never inserts a row itself, and never writes the server's columns
    expect((await pgError(asUser(rep.id, (q) => q("insert into public.external_calendars (organization_id, user_id, label, url_host) values ($1, $2, 'x', 'a.com')", [org, rep.id])))).code).toBe("42501");
    expect((await pgError(asUser(rep.id, (q) => q("update public.external_calendars set events = '[]', fail_count = 0 where id = $1", [id])))).code).toBe("42501");
  });

  it("only the calendar's owner reads its row (and so its event names); renames, switches off and deletes only their own", async () => {
    const mine = await asUser(rep.id, (q) => count(q, "select 1 from public.external_calendars where organization_id = $1", [org]));
    expect(mine).toBe(3);
    expect(await asUser(colleague.id, (q) => count(q, "select 1 from public.external_calendars where user_id = $1", [rep.id]))).toBe(0);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.external_calendars where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.external_calendars"))).toBe(0);
    const repCal = await asAdmin((q) => one<{ id: string }>(q, "select id from public.external_calendars where user_id = $1 order by created_at limit 1", [rep.id]));
    // someone else's update or delete touches nothing
    expect(await asUser(colleague.id, async (q) => (await q("update public.external_calendars set label = 'נפרץ' where id = $1 returning id", [repCal.id])).rows.length)).toBe(0);
    expect(await asUser(owner.id, async (q) => (await q("delete from public.external_calendars where id = $1 returning id", [repCal.id])).rows.length)).toBe(0);
    expect(await asUser(rep.id, async (q) => (await q("update public.external_calendars set label = 'פרטי 2', is_active = true where id = $1 returning id", [repCal.id])).rows.length)).toBe(1);
  });

  it("the queue: only while a worker asked, one job per due calendar, ids only; the claim answers the envelope on the live lease", async () => {
    const cal = await add(owner.id, org, "של הבעלים");
    await workerSeen(false);
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.external_calendars where id = $1 and job_id is not null", [cal]))).toBe(0);
    await workerSeen(true);
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    const job = await asAdmin((q) => one<{ payload: Record<string, string> }>(q, "select j.payload from app.jobs j join public.external_calendars c on c.job_id = j.id where c.id = $1", [cal]));
    expect(job.payload).toEqual({ calendar_id: cal });
    // queued once: a second run adds nothing
    const before = await asAdmin((q) => count(q, "select 1 from app.jobs where kind = 'calendar.pull' and payload ->> 'calendar_id' = $1", [cal]));
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.jobs where kind = 'calendar.pull' and payload ->> 'calendar_id' = $1", [cal]))).toBe(before);

    const run = await claimFor(cal);
    expect(await run.claim(randomUUID())).toEqual({ refused: "stale" });
    const claimed = await run.claim();
    expect(Object.keys(claimed).sort()).toEqual(["calendar_id", "secret", "time_zone", "user_id"]);
    expect(claimed).toMatchObject({ calendar_id: cal, user_id: owner.id, secret: ENVELOPE });

    // the record judges the events again: a malformed set is a failure, never kept
    expect(await run.record("ok", [{ s: "bad", e: "bad", a: false }])).toEqual({ status: "failed", code: "invalid_events" });
    const after = await asAdmin((q) => one<{ fail_count: number; last_error_code: string; job_id: string | null }>(q, "select fail_count, last_error_code, job_id from public.external_calendars where id = $1", [cal]));
    expect(after).toEqual({ fail_count: 1, last_error_code: "invalid_events", job_id: null });
    // the job is done for this calendar: a second record answers finished
    expect(await run.record("ok", [])).toEqual({ status: "finished" });
  });

  it("not service_role: the claim and the record are refused to people", async () => {
    for (const fn of ["external_calendar_claim($1, $1)", "external_calendar_record($1, $1, 'ok')"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`select public.${fn}`, [randomUUID()])))).code).toBe("42501");
    }
    expect((await pgError(asUser(owner.id, (q) => q("select app.queue_external_calendar_pulls()")))).code).toBe("42501");
  });

  it("a good pull keeps the events (names for the owner) and the busy time; others see busy time only", async () => {
    const cal = await asAdmin((q) => one<{ id: string }>(q, "select id from public.external_calendars where user_id = $1 order by created_at limit 1", [rep.id])).then((r) => r.id);
    await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null, fail_count = 0 where id = $1", [cal]));
    await workerSeen(true);
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    const run = await claimFor(cal);
    await run.claim();
    const start = Date.now() + 2 * DAY;
    const events = [
      { s: iso(start), e: iso(start + 3_600_000), a: false, t: "רופא שיניים" },
      { s: iso(start + 1_800_000), e: iso(start + 5_400_000), a: false, t: null },
    ];
    expect(await run.record("ok", events)).toEqual({ status: "done", events: 2 });
    const busy = (user: string, people: string[]) =>
      asUser(user, async (q) =>
        (await q<{ user_id: string; summary: string | null; all_day: boolean | null; starts_at: Date; ends_at: Date }>("select * from public.external_calendar_busy($1, $2, $3, $4)", [org, people, new Date(start - DAY), new Date(start + DAY)])).rows,
      );
    const own = await busy(rep.id, [rep.id]);
    expect(own.map((r) => r.summary)).toEqual(["רופא שיניים", null]);
    expect(own.every((r) => r.all_day === false)).toBe(true);
    const seen = await busy(colleague.id, [rep.id]);
    // merged, no name, no event boundary
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ user_id: rep.id, summary: null, all_day: null });
    expect(seen[0].ends_at.getTime() - seen[0].starts_at.getTime()).toBe(5_400_000);
    // an outsider is refused; a window over 45 days is refused
    expect((await pgError(busy(outsider.id, [rep.id]))).code).toBe("42501");
    // asked in the outsider's own business, the rep (not a member there) has no busy time
    expect(await asUser(outsider.id, async (q) => (await q("select * from public.external_calendar_busy($1, $2, $3, $4)", [otherOrg, [rep.id], new Date(start - DAY), new Date(start + DAY)])).rows)).toEqual([]);
    expect((await pgError(asUser(rep.id, (q) => q("select * from public.external_calendar_busy($1, $2, now(), now() + interval '60 days')", [org, [rep.id]]))))).toMatchObject({ code: "22023" });
    // a calendar switched off stops counting
    await asUser(rep.id, (q) => q("update public.external_calendars set is_active = false where id = $1", [cal]));
    expect(await busy(colleague.id, [rep.id])).toHaveLength(0);
    await asUser(rep.id, (q) => q("update public.external_calendars set is_active = true where id = $1", [cal]));
    expect(await busy(colleague.id, [rep.id])).toHaveLength(1);
  });

  it("booking pages never offer the rep's external busy time", async () => {
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'UTC' where id = $1", [org]);
      await q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
        [org],
      );
      await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [colleague.id, JSON.stringify(ALL_WEEK)]);
    });
    const type = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.meeting_types (organization_id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes) values ($1, 'שיחה', 60, 0, 0) returning id", [org])).id,
    );
    const page = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, min_notice_minutes, max_days_ahead, slot_step_minutes) values ($1, $2, 'דף', $3, 0, 14, 60) returning id",
          [org, colleague.id, type],
        )
      ).id,
    );
    const day = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
    const slots = () =>
      asAdmin(async (q) => (await q<{ s: Date }>("select s from app.booking_slots($1, $2::date, 1) s", [page, day])).rows.map((r) => r.s.toISOString()));
    const before = await slots();
    expect(before).toContain(`${day}T10:00:00.000Z`);
    // the colleague's calendar: busy 10:00-11:30 that day
    const cal = await asAdmin((q) => one<{ id: string }>(q, "select id from public.external_calendars where user_id = $1", [colleague.id])).then((r) => r.id);
    await asAdmin((q) =>
      q("update app.external_calendar_busy set busy = tstzmultirange(tstzrange($2::timestamptz, $3::timestamptz)) where calendar_id = $1", [cal, `${day}T10:00:00Z`, `${day}T11:30:00Z`]),
    );
    // owner (874) ב (021634): busy time counts only after a good read within 7 days
    expect(await slots()).toContain(`${day}T10:00:00.000Z`);
    await asAdmin((q) => q("update public.external_calendars set last_ok_at = now() where id = $1", [cal]));
    const after = await slots();
    expect(after).not.toContain(`${day}T10:00:00.000Z`);
    expect(after).not.toContain(`${day}T11:00:00.000Z`);
    expect(after).toContain(`${day}T12:00:00.000Z`);
    expect(after).toContain(`${day}T09:00:00.000Z`);
    // switched off: offered again
    await asUser(colleague.id, (q) => q("update public.external_calendars set is_active = false where id = $1", [cal]));
    expect(await slots()).toContain(`${day}T10:00:00.000Z`);
  });

  it("3 failures in a row tell the person once per business day, naming only their own calendar", async () => {
    const cal = await add(owner.id, org, "יומן כושל");
    const notices = () => asAdmin((q) => count(q, "select 1 from public.notifications where user_id = $1 and entity_type = 'external_calendar' and entity_id = $2", [owner.id, cal]));
    for (let i = 0; i < 4; i++) {
      await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null where id = $1", [cal]));
      await workerSeen(true);
      await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
      const run = await claimFor(cal);
      await run.claim();
      expect(await run.record("failed", null, i === 0 ? "made_up_code" : "timeout")).toMatchObject({ status: "failed", code: i === 0 ? "other" : "timeout" });
    }
    expect(await notices()).toBe(1);
    const row = await asAdmin((q) => one<{ fail_count: number; failing_since: Date | null }>(q, "select fail_count, failing_since from public.external_calendars where id = $1", [cal]));
    expect(row.fail_count).toBe(4);
    expect(row.failing_since).not.toBeNull();
  });

  it("a suspended member's calendar is refused by the claim and never queued", async () => {
    const cal = await asAdmin((q) => one<{ id: string }>(q, "select id from public.external_calendars where user_id = $1 and is_active order by created_at limit 1", [rep.id])).then((r) => r.id);
    await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null, fail_count = 0 where user_id = $1", [rep.id]));
    await workerSeen(true);
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    const run = await claimFor(cal);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, rep.id]));
    expect(await run.claim()).toEqual({ refused: "member_off" });
    await asAdmin((q) => q("update public.external_calendars set last_pulled_at = null, job_id = null where user_id = $1", [rep.id]));
    await asAdmin((q) => q("select app.queue_external_calendar_pulls()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.external_calendars where user_id = $1 and job_id is not null", [rep.id]))).toBe(0);
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, rep.id]));
  });

  it("removing a calendar removes its envelope and busy time with it", async () => {
    const id = await asAdmin((q) => one<{ id: string }>(q, "select id from public.external_calendars where user_id = $1 order by created_at desc limit 1", [rep.id])).then((r) => r.id);
    expect(await asUser(rep.id, async (q) => (await q("delete from public.external_calendars where id = $1 returning id", [id])).rows.length)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.external_calendar_secrets where calendar_id = $1", [id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.external_calendar_busy where calendar_id = $1", [id]))).toBe(0);
  });
});

// The worker's path, its helpers, the person's add and the busy reader, pinned by md5(pg_get_functiondef) without carriage
// returns. A change needs a fresh independent review against hard rule 5's conditions for GAP-07 (ids only in the queue, the
// live lease, the envelope only, names only to the owner, busy time only to everyone else).
const PINNED: Record<string, string> = {
  "app.booking_rep_slots": "884cc4204883cbfedb9a5d4156eec4b9",
  // 021634 (owner (873) ב, (874) ב): a viewer's calendars and a calendar not read for 7 days no longer count
  "app.external_busy_of": "ba35d7ac69d25e99780d9f30201870e1",
  "app.external_calendar_codes": "986a879e15c4f56aa1750f5ba97c3788",
  "app.external_calendar_events_ok": "51190c2830f98a5a59ebde2ef53e6a7c",
  "app.external_calendar_job": "81b93d0912da23ef495b8bdce04118b0",
  // 021634 (873) ב: refuses a viewer's calendar
  "app.external_calendar_refusal": "7470e84a3d5073f95cf4415d07609f43",
  // 021634 (874) ב: the 7 days
  "app.external_calendar_stale_days": "8fb7ddca8a296e9fbf4b5f5e92613b8a",
  // 021634: no viewer's calendar queued; the one stale notice per episode
  "app.queue_external_calendar_pulls": "b555420b8e65cbdd33b5b602e04ddb8f",
  // 021634 (873) ב: a viewer refused (hint external_calendar:viewer)
  "public.external_calendar_add": "992aec91baf493b8604807d72cfe7864",
  // 021634: the caller's own events only while not a viewer and read within 7 days
  // RVW-233 (_review_1225.sql, reviewed 25 December 2026): others' busy time only for a person who can write (app.can_write,
  // as meeting_busy); the caller's own events unchanged; rechecked by a diff of the bodies
  "public.external_calendar_busy": "9201c93556ebc4c9197d85ec8945b485",
  "public.external_calendar_claim": "361b0dbefa89fefa00b259995f0a9dc2",
  // 021634 (876) ב: {events, unread}; a good read clears the stale mark; no 3-failure notice once stale
  "public.external_calendar_record": "c7c2fea536b2e7e376e36376c2a2def2",
};

describe("GAP-07: the reviewed functions", () => {
  it("are the pinned ones, with the grants they need", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string }>(
            `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname || '.' || p.proname = any($1::text[])`,
            [Object.keys(PINNED)],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(PINNED);
    const grants = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; service: boolean; authed: boolean; anon: boolean }>(
            `select p.proname as name,
                    has_function_privilege('service_role', p.oid, 'execute') as service,
                    has_function_privilege('authenticated', p.oid, 'execute') as authed,
                    has_function_privilege('anon', p.oid, 'execute') as anon
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname like 'external_calendar_%'`,
          )
        ).rows,
    );
    const by = Object.fromEntries(grants.map((g) => [g.name, g]));
    expect(by.external_calendar_claim).toMatchObject({ service: true, authed: false, anon: false });
    expect(by.external_calendar_record).toMatchObject({ service: true, authed: false, anon: false });
    expect(by.external_calendar_add).toMatchObject({ authed: true, anon: false });
    expect(by.external_calendar_busy).toMatchObject({ authed: true, anon: false });
  });
});
