import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

// OPS-11 (021509): product usage, daily counts per business and capability kept in schema app, derived by a nightly
// job, read only through public.platform_product_usage at aal2 by the platform owner, support and readonly.

const staffIds: string[] = [];
const makeStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};

let owner: { id: string };
let support: { id: string };
let finance: { id: string };
let readonly: { id: string };
let alice: { id: string };
let bob: { id: string };
let orgA: string;
let orgB: string;

const TODAY = "(now() at time zone 'Asia/Jerusalem')::date";

type Usage = {
  keys: string[];
  series: { period: string; key: string; count: number; peak_businesses: number }[];
  totals: Record<string, { count: number; peak_businesses: number; businesses?: number }>;
  by_business: boolean;
  snapshot_complete: boolean;
  first_day: string | null;
  businesses: { id: string; total: number; counts: Record<string, number> }[];
  business_total: number;
  grain: string;
  org: string | null;
};

const read = (userId: string, args: unknown[]) =>
  asMfaUser(userId, async (q) =>
    (await q<{ u: Usage }>("select public.platform_product_usage($1::date, $2::date, $3, $4::uuid, $5, $6) as u", args)).rows[0].u,
  );

const daysAgo = async (n: number) =>
  asAdmin(async (q) => (await q<{ d: string }>(`select to_char(${TODAY} - $1::integer, 'YYYY-MM-DD') as d`, [n])).rows[0].d);

const rows = (org: string) =>
  asAdmin(async (q) =>
    Object.fromEntries(
      (await q<{ key: string; count: number }>("select key, count from app.product_usage_days where organization_id = $1 and day = " + TODAY, [org])).rows.map((r) => [r.key, r.count]),
    ),
  );

beforeAll(async () => {
  await asAdmin(async (q) => {
    for (const t of KEPT) kept[t] = (await q<{ r: unknown }>(`select coalesce(jsonb_agg(t), '[]'::jsonb) as r from ${t} t`)).rows[0].r;
  });
  owner = await createUser("ops11-owner");
  support = await createUser("ops11-support");
  finance = await createUser("ops11-finance");
  readonly = await createUser("ops11-readonly");
  await makeStaff(owner.id, "owner");
  await makeStaff(support.id, "support");
  await makeStaff(finance.id, "finance");
  await makeStaff(readonly.id, "readonly");
  alice = await createUser("ops11-alice");
  bob = await createUser("ops11-bob");
  orgA = await createOrg(alice.id, "עסק שימוש");
  orgB = await createOrg(bob.id, "עסק אחר");
});

// The kept tables this file writes, put back as they were at the start (test 486 counts what is already there).
const KEPT = ["app.product_usage_turns", "app.product_usage_key_days", "app.product_usage_org_ranges", "app.product_usage_range_keys", "app.product_usage_state"];
const kept: Record<string, unknown> = {};

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
    await q("delete from app.product_usage_days where organization_id = any($1::uuid[])", [[orgA, orgB]]);
    for (const t of KEPT) {
      if (kept[t] === undefined) continue; // the copy was never saved: never empty the table
      await q(`delete from ${t}`);
      // a row of a business that no longer exists is left out
      const org = t === "app.product_usage_turns" || t === "app.product_usage_org_ranges";
      await q(
        `insert into ${t} select * from jsonb_populate_recordset(null::${t}, $1::jsonb) r` +
          (org ? " where exists (select 1 from public.organizations o where o.id = r.organization_id)" : ""),
        [JSON.stringify(kept[t])],
      );
    }
  });
  await closePool();
});

describe("OPS-11: product usage", () => {
  it("counts a business's day by capability, leaving out imports, sample data, the bin and other businesses", async () => {
    const carol = await addMember(orgA, alice.id, "member", "ops11-carol");
    const lead = await insertLead(alice.id, orgA, { full_name: "לקוח סודי", email: "secret@example.test" });
    await insertLead(carol.id, orgA, { full_name: "לקוח שני" });
    const binned = await insertLead(alice.id, orgA, { full_name: "בסל" });
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [binned]));
    const job = await asUser(alice.id, async (q) =>
      (await q<{ id: string }>("insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'x.csv', 'skip') returning id", [orgA])).rows[0].id,
    );
    await insertLead(alice.id, orgA, { full_name: "מיובא", import_job_id: job });
    await asUser(alice.id, (q) => q("select public.sample_data_add($1)", [orgA]));
    await asUser(alice.id, (q) =>
      q("insert into public.activities (organization_id, type, body, lead_id) values ($1, 'call', 'שיחה סודית', $2), ($1, 'note', 'הערה', $2)", [orgA, lead]),
    );
    await asUser(alice.id, (q) => q("insert into public.tasks (organization_id, title, lead_id) values ($1, 'משימה', $2)", [orgA, lead]));
    // an entry the server marks (metadata.kind) is not a logged note
    await asAdmin((q) =>
      q("insert into public.activities (organization_id, type, body, lead_id, created_by, metadata) values ($1, 'note', 'סימון', $2, $3, '{\"kind\": \"import_note\"}')", [orgA, lead, alice.id]),
    );
    // a weekly series of three is one booking; a single meeting is another
    const times = [0, 1, 2].map((n) => {
      const day = new Date(Date.UTC(2027, 0, 3 + 7 * n)).toISOString().slice(0, 10);
      return { starts_at: `${day}T08:00:00Z`, ends_at: `${day}T09:00:00Z` };
    });
    await asUser(alice.id, (q) =>
      q("select public.create_meeting_series($1, $2, $3, $4::uuid[])", [orgA, JSON.stringify({ title: "טיפול", meeting_type: "in_person" }), JSON.stringify(times), []]),
    );
    await asUser(alice.id, (q) =>
      q("insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'פגישה', '2027-02-01T08:00:00Z', '2027-02-01T09:00:00Z')", [orgA]),
    );
    const bLead = await insertLead(bob.id, orgB, { full_name: "ליד של עסק אחר" });

    for (const org of [orgA, orgB]) await asAdmin((q) => q(`select app.product_usage_count_day($1, ${TODAY})`, [org]));
    const a = await rows(orgA);
    expect(a.leads_created).toBe(2);
    expect(a.notes_logged).toBe(2);
    expect(a.tasks_created).toBe(1);
    expect(a.meetings_created).toBe(2);
    expect(a.imports).toBe(1);
    expect(a.contacts_created).toBeUndefined(); // sample contacts are left out and nothing else made one
    expect(await rows(orgB)).toEqual({ leads_created: 1 });

    // counting again gives the same rows; no zero rows
    await asAdmin((q) => q(`select app.product_usage_count_day($1, ${TODAY})`, [orgA]));
    expect(await rows(orgA)).toEqual(a);
    expect(await asAdmin(async (q) => (await q("select 1 from app.product_usage_days where count <= 0")).rowCount)).toBe(0);

    // a recount that no longer finds a key keeps its row at 0; back to 1 once the lead is out of the bin
    await asAdmin((q) => q("update public.leads set deleted_at = now() where id = $1", [bLead]));
    await asAdmin((q) => q(`select app.product_usage_count_day($1, ${TODAY})`, [orgB]));
    expect(await rows(orgB)).toEqual({ leads_created: 0 });
    await asAdmin((q) => q("update public.leads set deleted_at = null where id = $1", [bLead]));
    await asAdmin((q) => q(`select app.product_usage_count_day($1, ${TODAY})`, [orgB]));
    expect(await rows(orgB)).toEqual({ leads_created: 1 });
  });

  it("stores nothing personal and nothing a client can reach", async () => {
    await asAdmin(async (q) => {
      const cols = (await q<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'product_usage_days' order by ordinal_position",
      )).rows.map((r) => r.c);
      expect(cols).toEqual(["organization_id", "day", "key", "count"]);
      const turnCols = (await q<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'product_usage_turns' order by ordinal_position",
      )).rows.map((r) => r.c);
      expect(turnCols).toEqual(["organization_id", "counted_through", "backfilled", "failures", "counted_at"]);
      const sumCols = (await q<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'product_usage_key_days' order by ordinal_position",
      )).rows.map((r) => r.c);
      expect(sumCols).toEqual(["day", "key", "count", "businesses", "refreshed_at"]); // no business id
      const rangeCols = (await q<{ c: string }>(
        "select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'product_usage_org_ranges' order by ordinal_position",
      )).rows.map((r) => r.c);
      expect(rangeCols).toEqual(["range_days", "organization_id", "as_of", "total", "counts", "refreshed_at"]);
      for (const t of ["app.product_usage_days", "app.product_usage_turns", "app.product_usage_key_days", "app.product_usage_org_ranges", "app.product_usage_range_keys", "app.product_usage_state"]) {
        const r = (await q<{ rls: boolean }>("select relrowsecurity as rls from pg_class where oid = $1::regclass", [t])).rows[0];
        expect(r.rls, t).toBe(true);
        for (const role of ["anon", "authenticated", "service_role"]) {
          const g = (await q<{ g: boolean }>("select has_table_privilege($1, $2, 'select') or has_table_privilege($1, $2, 'insert') as g", [role, t])).rows[0];
          expect(g.g, `${role} ${t}`).toBe(false);
        }
      }
      for (const fn of [
        "app.product_usage_keys()",
        "app.product_usage_count_day(uuid, date)",
        "app.product_usage_key_days_refresh(date, date)",
        "app.product_usage_ranges_refresh(date)",
        "app.run_product_usage(integer, integer, time)",
        "app.run_product_usage_purge()",
      ]) {
        for (const role of ["anon", "authenticated", "service_role"]) {
          const g = (await q<{ g: boolean }>("select has_function_privilege($1, $2, 'execute') as g", [role, fn])).rows[0];
          expect(g.g, `${role} ${fn}`).toBe(false);
        }
      }
      const pub = "public.platform_product_usage(date, date, text, uuid, integer, integer)";
      expect((await q<{ g: boolean }>("select has_function_privilege('anon', $1, 'execute') as g", [pub])).rows[0].g).toBe(false);
      // a key outside the closed list is refused by the table
      const bad = await pgError(q(`insert into app.product_usage_days values ($1, ${TODAY}, 'customer_names', 1)`, [orgA]));
      expect(bad.code).toBe("23514");
    });
    await expect(asService((q) => q(`select app.product_usage_count_day($1, ${TODAY})`, [orgA]))).rejects.toMatchObject({ code: "42501" });
  });

  it("the platform owner, support, readonly and finance (787 ב) read at aal2; members, a session without aal2 and anon do not", async () => {
    const from = await daysAgo(6);
    const to = await daysAgo(0);
    await asAdmin((q) => q(`select app.product_usage_key_days_refresh(${TODAY} - 6, ${TODAY})`));
    await asAdmin((q) => q(`select app.product_usage_ranges_refresh(${TODAY})`));
    for (const who of [owner.id, support.id, readonly.id, finance.id]) {
      const u = await read(who, [from, to, "day", null, 50, 0]);
      expect(u.totals.leads_created).toEqual({ count: 3, peak_businesses: 2, businesses: 2 });
      expect(u.keys.length).toBe(21);
      expect(u.by_business).toBe(true);
      expect(u.first_day).toBe(to);
    }
    // any other range reads the kept sums only: no distinct businesses and no business page
    for (const back of [200, 8]) {
      const other = await read(owner.id, [await daysAgo(back), to, "month", null, 50, 0]);
      expect(other.by_business, String(back)).toBe(false);
      expect(other.totals.leads_created).toEqual({ count: 3, peak_businesses: 2 });
      expect(other.businesses).toEqual([]);
    }
    // a range of the snapshot's length that does not end on its day neither
    expect((await read(owner.id, [await daysAgo(7), await daysAgo(1), "day", null, 50, 0])).by_business).toBe(false);
    const sql = "select public.platform_product_usage(current_date - 1, current_date)";
    expect((await pgError(asMfaUser(alice.id, (q) => q(sql)))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q(sql)))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q(sql)))).code).toBe("42501");
    // ranges and grains
    for (const [f, t, g, hint] of [
      [to, from, "day", "product_usage:range"],
      ["2025-12-31", to, "day", "product_usage:range"],
      [await daysAgo(400), to, "day", "product_usage:range"],
      [from, await daysAgo(-1), "day", "product_usage:range"],
      [from, to, "year", "product_usage:grain"],
    ] as const) {
      expect(await pgError(read(owner.id, [f, t, g, null, 50, 0]))).toMatchObject({ code: "22023", hint });
    }
  });

  it("answers per period and business by id only, one business alone, and logs the filters only", async () => {
    const from = await daysAgo(6);
    const to = await daysAgo(0);
    const before = await asAdmin(async (q) => Number((await q<{ n: string }>("select count(*) as n from app.platform_log where action = 'product_usage.read'")).rows[0].n));
    const all = await read(support.id, [from, to, "week", null, 1, 0]);
    expect(all.grain).toBe("week");
    expect(all.business_total).toBe(2);
    expect(all.businesses).toHaveLength(1);
    expect(all.businesses[0].id).toBe(orgA); // the larger total first
    expect(Object.keys(all.businesses[0]).sort()).toEqual(["counts", "id", "total"]);
    expect(JSON.stringify(all)).not.toContain("עסק שימוש");
    expect(JSON.stringify(all)).not.toContain("secret@example.test");
    const leadsRows = all.series.filter((s) => s.key === "leads_created");
    expect(leadsRows.reduce((n, s) => n + s.count, 0)).toBe(3);

    const one = await read(readonly.id, [from, to, "month", orgB, 50, 0]);
    expect(one.org).toBe(orgB);
    expect(one.totals).toEqual({ leads_created: { count: 1, peak_businesses: 1, businesses: 1 } });
    expect(one.businesses).toEqual([]);

    await asAdmin(async (q) => {
      const log = (await q<{ details: Record<string, unknown>; organization_id: string | null }>(
        "select details, organization_id from app.platform_log where action = 'product_usage.read' order by id desc limit 2",
      )).rows;
      expect(Number((await q<{ n: string }>("select count(*) as n from app.platform_log where action = 'product_usage.read'")).rows[0].n)).toBe(before + 2);
      expect(Object.keys(log[0].details).sort()).toEqual(["from", "grain", "one_business", "to"]);
      expect(log[0].organization_id).toBe(orgB);
      expect(log[1].organization_id).toBeNull();
    });
  });

  it("the nightly job: new businesses back 30 days, known ones up to 7 missed days with a gap line, then the sums", async () => {
    const yesterday = await daysAgo(1);
    const nineAgo = await daysAgo(9);
    // leads made yesterday noon and 9 days ago (Jerusalem) in orgB
    const lead = await insertLead(bob.id, orgB, { full_name: "אתמול" });
    const older = await insertLead(bob.id, orgB, { full_name: "לפני תשעה ימים" });
    // created_at is frozen by touch_row: arrange old rows with triggers off
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.leads set created_at = (($1::date)::timestamp + interval '12 hours') at time zone 'Asia/Jerusalem' where id = $2", [yesterday, lead]);
      await q("update public.leads set created_at = (($1::date)::timestamp + interval '12 hours') at time zone 'Asia/Jerusalem' where id = $2", [nineAgo, older]);
      await q("update public.organizations set created_at = now() - interval '40 days' where id = any($1::uuid[])", [[orgA, orgB]]);
    });
    await asAdmin(async (q) => {
      // every other business is already counted; A (counted before) waits since 12 days ago, B was never counted
      await q("insert into app.product_usage_turns (organization_id, counted_through, backfilled) select id, $1::date, true from public.organizations where id <> all($2::uuid[]) on conflict (organization_id) do update set counted_through = excluded.counted_through", [yesterday, [orgA, orgB]]);
      await q("insert into app.product_usage_turns (organization_id, counted_through, backfilled) values ($1, $2::date - 12, true) on conflict (organization_id) do update set counted_through = excluded.counted_through, backfilled = true", [orgA, yesterday]);
      await q("delete from app.product_usage_turns where organization_id = $1", [orgB]);
    });
    const run = (limit: number, budget = 45000) =>
      asAdmin(async (q) => (await q<{ n: number }>("select app.run_product_usage($1, $2, time '24:00') as n", [limit, budget])).rows[0].n);
    const through = (org: string) =>
      asAdmin(async (q) => (await q<{ d: string | null }>("select to_char(counted_through, 'YYYY-MM-DD') as d from app.product_usage_turns where organization_id = $1", [org])).rows[0]?.d ?? null);
    const leadsOf = (org: string, day: string) =>
      asAdmin(async (q) =>
        (await q<{ count: number }>("select count from app.product_usage_days where organization_id = $1 and day = $2::date and key = 'leads_created'", [org, day])).rows[0]?.count,
      );
    const gaps = () =>
      asAdmin(async (q) =>
        (await q<{ details: Record<string, string> }>("select details from app.platform_log where action = 'product_usage.gap' and organization_id = $1", [orgA])).rows.map((r) => r.details),
      );

    expect(await run(1, 0)).toBe(0); // no budget: nothing counted
    expect(await through(orgB)).toBeNull();
    expect(await run(1)).toBe(1); // B first (never counted), back 30 days
    expect(await through(orgB)).toBe(yesterday);
    expect(await leadsOf(orgB, yesterday)).toBe(1);
    expect(await leadsOf(orgB, nineAgo)).toBe(1);
    expect(await through(orgA)).not.toBe(yesterday);
    expect(await gaps()).toEqual([]);
    // A still waits for yesterday: no snapshot is made, and the read says the list is not complete
    expect((await asAdmin((q) => q<{ p: boolean }>("select ranges_pending as p from app.product_usage_state"))).rows).toEqual([{ p: true }]);
    const partial = await read(owner.id, [await daysAgo(30), yesterday, "week", null, 50, 0]);
    expect(partial.snapshot_complete).toBe(false);
    expect(partial.by_business).toBe(false);
    expect(await run(1)).toBe(1); // then A: only the last 7 days, the 5 days before them are a gap
    expect(await through(orgA)).toBe(yesterday);
    expect(await gaps()).toEqual([{ from: await daysAgo(12), to: await daysAgo(8) }]);
    expect(await run(10)).toBe(0); // nothing left
    // the sums waited for nothing more, and the snapshot of yesterday was made: the 30-day page lists B by id
    expect((await asAdmin((q) => q<{ sums_from: string | null; ranges_pending: boolean; d: string }>(
      "select sums_from, ranges_pending, to_char(ranges_as_of, 'YYYY-MM-DD') as d from app.product_usage_state",
    ))).rows).toEqual([{ sums_from: null, ranges_pending: false, d: yesterday }]);
    const month = await read(owner.id, [await daysAgo(30), yesterday, "week", null, 50, 0]);
    expect(month.by_business).toBe(true);
    expect(month.snapshot_complete).toBe(true);
    expect(month.businesses.map((b) => b.id)).toContain(orgB);
    expect(month.totals.leads_created.businesses).toBeGreaterThanOrEqual(1);
    // the sums of the counted days: yesterday's lead of B and the 9-day-old one
    const sum = (day: string) =>
      asAdmin(async (q) =>
        (await q<{ count: string; businesses: number }>("select count, businesses from app.product_usage_key_days where day = $1::date and key = 'leads_created'", [day])).rows[0],
      );
    expect(await sum(yesterday)).toMatchObject({ count: "1", businesses: 1 });
    expect(await sum(nineAgo)).toMatchObject({ count: "1", businesses: 1 });
    // a sum that fell to nothing stays at 0 and is not read
    await asAdmin((q) => q("insert into app.product_usage_key_days (day, key, count, businesses) values ($1::date, 'exports', 7, 1) on conflict (day, key) do update set count = 7", [yesterday]));
    await asAdmin((q) => q("select app.product_usage_key_days_refresh($1::date, $1::date)", [yesterday]));
    expect((await asAdmin((q) => q("select count from app.product_usage_key_days where day = $1::date and key = 'exports'", [yesterday]))).rows[0]).toEqual({ count: "0" });
  });

  it("a business in deletion is left out of the snapshot and of the businesses per day", async () => {
    const yesterday = await daysAgo(1);
    await asAdmin(async (q) => {
      await q("update public.organizations set deleted_at = now() where id = $1", [orgB]);
      await q("select app.product_usage_ranges_refresh($1::date)", [yesterday]);
      await q("select app.product_usage_key_days_refresh($1::date, $1::date)", [yesterday]);
      const listed = (await q("select 1 from app.product_usage_org_ranges where organization_id = $1 and as_of = $2::date and total > 0", [orgB, yesterday])).rowCount;
      const day = (await q<{ count: string; businesses: number }>(
        "select count, businesses from app.product_usage_key_days where day = $1::date and key = 'leads_created'",
        [yesterday],
      )).rows[0];
      await q("update public.organizations set deleted_at = null where id = $1", [orgB]);
      await q("select app.product_usage_ranges_refresh($1::date)", [yesterday]);
      await q("select app.product_usage_key_days_refresh($1::date, $1::date)", [yesterday]);
      expect(listed).toBe(0);
      expect(day).toEqual({ count: "1", businesses: 0 }); // the sum keeps the count, the business is not counted
      expect((await q("select 1 from app.product_usage_org_ranges where organization_id = $1 and as_of = $2::date and total > 0", [orgB, yesterday])).rowCount).toBe(3);
    });
  });

  it("a third failure skips the business and logs the lost days; a cancel is no failure and stops the run", async () => {
    const yesterday = await daysAgo(1);
    const logs = (action: string) =>
      asAdmin(async (q) =>
        (await q<{ details: Record<string, string> }>("select details from app.platform_log where action = $1 and organization_id = $2 order by id", [action, orgA])).rows.map(
          (r) => r.details,
        ),
      );
    // one transaction: a trigger makes A's count fail with the given state, and is removed before the commit
    const withFailure = (code: string, failures: number) =>
      asAdmin(async (q) => {
        // a stale count of yesterday that the recount sets to 0, so the trigger below always fires
        await q("insert into app.product_usage_days values ($1, $2::date, 'exports', 5) on conflict (organization_id, day, key) do update set count = 5", [orgA, yesterday]);
        await q(
          `create function app.ops11_fail() returns trigger language plpgsql as $f$ begin if new.organization_id = '${orgA}' then raise exception 'boom' using errcode = '${code}'; end if; return new; end $f$`,
        );
        await q("create trigger ops11_fail before insert or update on app.product_usage_days for each row execute function app.ops11_fail()");
        await q("update app.product_usage_turns set counted_through = $2::date - 2, failures = $3, backfilled = true where organization_id = $1", [orgA, yesterday, failures]);
        await q("update app.product_usage_state set sums_from = null, ranges_pending = false");
        const n = (await q<{ n: number }>("select app.run_product_usage(10, 45000, time '24:00') as n")).rows[0].n;
        const turn = (await q<{ d: string; failures: number }>(
          "select to_char(counted_through, 'YYYY-MM-DD') as d, failures from app.product_usage_turns where organization_id = $1",
          [orgA],
        )).rows[0];
        await q("drop trigger ops11_fail on app.product_usage_days");
        await q("drop function app.ops11_fail()");
        return { n, turn };
      });

    // a cancel: not counted as a failure, the run ends, nothing is skipped
    const cancelled = await withFailure("57014", 2);
    expect(cancelled.n).toBe(0);
    expect(cancelled.turn).toEqual({ d: await daysAgo(3), failures: 2 });
    expect(await logs("product_usage.skipped")).toEqual([]);

    // a third ordinary failure: skipped to yesterday, the lost days logged (first and last only)
    const failed = await withFailure("XX000", 2);
    expect(failed.n).toBe(0);
    expect(failed.turn).toEqual({ d: yesterday, failures: 0 });
    expect(await logs("product_usage.skipped")).toEqual([{ from: await daysAgo(2), to: yesterday, sqlstate: "XX000" }]);
  });

  it("removes counts older than 25 months through the pasted purge", async () => {
    await asAdmin(async (q) => {
      await q(`insert into app.product_usage_days values ($1, (${TODAY} - interval '26 months')::date, 'leads_created', 4), ($1, (${TODAY} - interval '24 months')::date, 'leads_created', 5)`, [orgA]);
      await q(`insert into app.product_usage_key_days (day, key, count, businesses) values ((${TODAY} - interval '26 months')::date, 'leads_created', 4, 1)`);
      expect((await q<{ n: number }>("select app.run_product_usage_purge() as n")).rows[0].n).toBe(2);
      expect((await q(`select 1 from app.product_usage_key_days where day < ${TODAY} - 700`)).rowCount).toBe(0);
      const left = (await q<{ count: number }>(`select count from app.product_usage_days where organization_id = $1 and day < ${TODAY} - 300`, [orgA])).rows;
      expect(left).toEqual([{ count: 5 }]);
    });
  });
});
