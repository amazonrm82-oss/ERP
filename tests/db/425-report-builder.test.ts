import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { RB_FIELDS, RB_OBJECT_INFO, RB_OBJECTS } from "@/features/report-builder/catalog";

import { awayFromMidnight, MIDNIGHT_WAIT_TIMEOUT_MS } from "./clock";
import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, insertLead, pgError, type Query } from "./helpers";

// RVW-191 ז: dates written relative to today in Israel and days the database works out from its own clock must belong to one
// day, so no test may straddle midnight there (as test 274)
beforeEach(() => awayFromMidnight(), MIDNIGHT_WAIT_TIMEOUT_MS);

afterAll(closePool);

// RVW-147: the bulk fixtures (20,000 leads; 50,000 meetings and tasks) are built once per speed block in a beforeAll with
// a timeout of its own, so the slower CI runner's fixture time never falls on a timed test or the default hook timeout.
const FIXTURE_TIMEOUT_MS = 180_000;

// RPT-04 / RPT-05 / RPT-06: the report builder runs ONE security invoker function, so RLS decides what is counted; the spec
// is read against a closed catalog and quoted values only; saved reports and dashboards are shared by role.

type U = { id: string; email: string };
type Row = { k1: string | null; l1: string | null; k2: string | null; l2: string | null; value: number };
type Answer = {
  allowed: boolean;
  rows?: Row[];
  more?: boolean;
  total?: number;
  current?: number;
  previous?: number;
  metric?: { fn: string; money: boolean };
  team_applied?: boolean;
  pipeline_applied?: boolean;
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const run = (user: string, org: string, spec: unknown, filters: unknown = {}) =>
  asUser(user, async (q) => (await one<{ r: Answer }>(q, "select public.custom_report_run($1, $2, $3) as r", [org, JSON.stringify(spec), JSON.stringify(filters)])).r);

const valueOf = (rows: Row[] | undefined, k1: string | null) => Number(rows?.find((r) => r.k1 === k1)?.value ?? 0);

describe("the catalog", () => {
  it("the screen's catalog is the database's (keys, kinds and flags)", async () => {
    for (const object of RB_OBJECTS) {
      const sql = await asAdmin(async (q) =>
        (await q<{ key: string; kind: string; plain: boolean; can_group: boolean; can_sum: boolean; money: boolean }>(
          "select key, kind, plain, can_group, can_sum, money from app.report_builder_builtin($1) order by key",
          [object],
        )).rows,
      );
      const ts = RB_FIELDS[object]
        .map((f) => ({ key: f.key, kind: f.kind, plain: f.plain === true, can_group: f.group === true, can_sum: f.sum === true, money: f.money === true }))
        .sort((a, b) => (a.key < b.key ? -1 : 1));
      expect(sql, object).toEqual(ts);
      const info = await asAdmin(async (q) => one<{ date_key: string; has_team: boolean; has_custom: boolean; max_days: number | null }>(q, "select date_key, has_team, has_custom, max_days from app.report_builder_object($1)", [object]));
      expect({ dateKey: info.date_key, hasTeam: info.has_team, hasCustom: info.has_custom, maxDays: info.max_days }, object).toEqual(RB_OBJECT_INFO[object]);
    }
  });

  it("the run is security invoker with jit off; the helpers are invoker too; anon executes none", async () => {
    const fns = await asAdmin(async (q) =>
      (await q<{ name: string; definer: boolean; config: string[] | null; anon: boolean }>(
        `select p.proname as name, p.prosecdef as definer, p.proconfig as config, has_function_privilege('anon', p.oid, 'execute') as anon
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where (n.nspname = 'public' and p.proname = 'custom_report_run') or (n.nspname = 'app' and p.proname like 'report_builder%')`,
      )).rows,
    );
    expect(fns.length).toBeGreaterThanOrEqual(9);
    for (const f of fns) {
      // the one exception: the timeline's row source (RPT-04 completion), a definer that answers ids and codes of one bounded
      // range to members only and leaves the subject rule to the invoker run; its body is pinned in test 617
      expect(f.definer, f.name).toBe(f.name === "report_builder_activity_rows");
      expect(f.anon, f.name).toBe(false);
    }
    expect(fns.find((f) => f.name === "custom_report_run")?.config).toEqual(expect.arrayContaining(['search_path=""', "jit=off"]));
  });
});

describe("running a report with the viewer's rights", () => {
  let owner: U, member: U, other: U, outsider: U;
  let org: string;
  let statusOther: string;
  let teamA: string, teamSub: string, teamB: string;

  beforeAll(async () => {
    owner = await createUser("rb-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "rb-member");
    other = await addMember(org, owner.id, "member", "rb-other");
    outsider = await createUser("rb-outsider");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    statusOther = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and not is_default order by position limit 1", [org])).id);
    [teamA, teamSub, teamB] = await asAdmin(async (q) => {
      const a = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'צפון') returning id", [org])).id;
      const s = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name, parent_team_id) values ($1, 'חיפה', $2) returning id", [org, a])).id;
      const b = (await one<{ id: string }>(q, "insert into public.teams (organization_id, name) values ($1, 'דרום') returning id", [org])).id;
      return [a, s, b];
    });
    await insertLead(owner.id, org, { full_name: "דנה כהן", campaign: "קיץ", budget_agorot: 100000, team_id: teamA });
    await insertLead(owner.id, org, { full_name: "יוסי לוי", campaign: "קיץ", budget_agorot: 300000, status_id: statusOther, team_id: teamSub });
    await insertLead(owner.id, org, { full_name: "O'Brien", campaign: "חורף", budget_agorot: 500000, team_id: teamB });
    await insertLead(member.id, org, { full_name: "ליד של נציג", campaign: "קיץ", owner_id: member.id });
  });

  it("an outsider, and a business without the plan flag, get {allowed:false}", async () => {
    expect(await run(outsider.id, org, { object: "lead" })).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"custom_reports\": false}' where organization_id = $1", [org]));
    expect(await run(owner.id, org, { object: "lead" })).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
  });

  it("RLS decides: the owner counts every lead, a member with 'own' visibility only theirs", async () => {
    const all = await run(owner.id, org, { object: "lead", groups: ["campaign"] });
    expect(all.allowed).toBe(true);
    expect(all.total).toBe(4);
    expect(valueOf(all.rows, "קיץ")).toBe(3);
    expect(valueOf(all.rows, "חורף")).toBe(1);
    // ordered by the biggest first
    expect(all.rows?.[0].k1).toBe("קיץ");
    const mine = await run(member.id, org, { object: "lead", groups: ["campaign"] });
    expect(mine.total).toBe(1);
    expect(mine.rows).toHaveLength(1);
    expect(await run(other.id, org, { object: "lead" })).toMatchObject({ total: 0 });
  });

  it("groups by a list field with its name and order, by two fields, and by a date bucket", async () => {
    const byStatus = await run(owner.id, org, { object: "lead", groups: ["status"], view: "funnel" });
    expect(byStatus.rows?.map((r) => r.l1)).toHaveLength(2);
    expect(byStatus.rows?.every((r) => typeof r.l1 === "string" && r.l1.length > 0)).toBe(true);
    const two = await run(owner.id, org, { object: "lead", groups: ["campaign", "status"] });
    expect(two.rows).toHaveLength(3);
    const byMonth = await run(owner.id, org, { object: "lead", groups: ["created:month"], view: "line" });
    expect(byMonth.rows).toHaveLength(1);
    expect(byMonth.rows?.[0].k1).toMatch(/^\d{4}-\d{2}-01$/);
    const owners = await run(owner.id, org, { object: "lead", groups: ["owner"] });
    expect(owners.rows?.find((r) => r.k1 === member.id)?.l1).toBe("rb-member");
  });

  it("metrics: sum, average and median of a money field, in agorot, marked money", async () => {
    const sum = await run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "budget" } });
    expect(sum.total).toBe(900000);
    expect(sum.metric?.money).toBe(true);
    expect((await run(owner.id, org, { object: "lead", metric: { fn: "avg", field: "budget" } })).total).toBe(300000);
    expect((await run(owner.id, org, { object: "lead", metric: { fn: "median", field: "budget" } })).total).toBe(300000);
    // with groups: a sum totals its groups, an average is the average of every record (not of the groups)
    expect((await run(owner.id, org, { object: "lead", groups: ["campaign"], metric: { fn: "sum", field: "budget" } })).total).toBe(900000);
    const avg = await run(owner.id, org, { object: "lead", groups: ["campaign"], metric: { fn: "avg", field: "budget" } });
    expect(avg.total).toBe(300000);
    expect(valueOf(avg.rows, "קיץ")).toBe(200000);
    // nothing matches: a count is 0
    expect((await run(owner.id, org, { object: "lead", groups: ["campaign"], filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "name", op: "equals", value: "אין כזה" }] }] } })).total).toBe(0);
    // the member's sum is of what they read
    expect((await run(member.id, org, { object: "lead", metric: { fn: "sum", field: "budget" } })).total).toBe(0);
  });

  it("filters: the LST-05 tree on text, list, number (in shekels) and date fields; quotes stay values", async () => {
    const f = (conditions: unknown[], match = "all") => ({ object: "lead", filter: { match: "all", groups: [{ match, conditions }] } });
    expect((await run(owner.id, org, f([{ field: "name", op: "contains", value: "כהן" }]))).total).toBe(1);
    expect((await run(owner.id, org, f([{ field: "name", op: "contains", value: "O'Brien" }]))).total).toBe(1);
    expect((await run(owner.id, org, f([{ field: "name", op: "contains", value: "'); select 1; --" }]))).total).toBe(0);
    expect((await run(owner.id, org, f([{ field: "status", op: "is", value: statusOther }]))).total).toBe(1);
    expect((await run(owner.id, org, f([{ field: "budget", op: "gt", value: "2000" }]))).total).toBe(2);
    expect((await run(owner.id, org, f([{ field: "owner", op: "is", value: "me" }]))).total).toBe(3);
    expect((await run(owner.id, org, f([{ field: "created", op: "last_days", value: "7" }]))).total).toBe(4);
    expect((await run(owner.id, org, f([{ field: "created", op: "older_than_days", value: "7" }]))).total).toBe(0);
    expect((await run(owner.id, org, f([{ field: "campaign", op: "equals", value: "חורף" }, { field: "budget", op: "lt", value: "2000" }], "any"))).total).toBe(2);
    expect((await run(owner.id, org, f([{ field: "converted", op: "is_false" }]))).total).toBe(4);
  });

  it("refuses anything outside the closed lists with 22023 and hint report_builder:spec or :field", async () => {
    const bad = async (spec: unknown, filters: unknown = {}) => pgError(run(owner.id, org, spec, filters));
    for (const spec of [
      { object: "users" },
      { object: "lead", view: "pie" },
      { object: "lead", groups: ["name"] },
      { object: "lead", groups: ["created"] },
      { object: "lead", groups: ["campaign", "campaign"] },
      { object: "lead", groups: ["campaign", "status", "source"] },
      { object: "lead", view: "line", groups: ["campaign"] },
      { object: "lead", view: "line", groups: ["created:month", "campaign"] },
      { object: "lead", view: "number", groups: ["campaign"] },
      { object: "lead", view: "bars" },
      { object: "lead", metric: { fn: "sum", field: "campaign" } },
      { object: "lead", metric: { fn: "max", field: "budget" } },
      { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "status", op: "contains", value: "x" }] }] } },
      { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "status", op: "is", value: "not-a-uuid'" }] }] } },
      { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "budget", op: "gt", value: "1; select" }] }] } },
      { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "created", op: "before", value: "2026-02-30" }] }] } },
      { object: "lead", period_days: 999 },
      // a filter tree or a group without its "match" (review L1)
      { object: "lead", filter: { groups: [{ match: "all", conditions: [{ field: "converted", op: "is_true" }] }] } },
      { object: "lead", filter: { match: "all", groups: [{ conditions: [{ field: "converted", op: "is_true" }] }] } },
      { object: "lead", filter: { match: "both", groups: [{ match: "all", conditions: [{ field: "converted", op: "is_true" }] }] } },
      { object: "lead", filter: { match: "all", groups: "x" } },
      // a bounded object reads its own date field only
      { object: "task", date_field: "due" },
      { object: "meeting", date_field: "created" },
    ]) {
      const e = await bad(spec);
      expect(e.code, JSON.stringify(spec)).toBe("22023");
      expect(e.hint, JSON.stringify(spec)).toBe("report_builder:spec");
    }
    for (const spec of [
      { object: "lead", groups: ["status_id; select 1"] },
      { object: "lead", groups: ["t.full_name"] },
      { object: "lead", metric: { fn: "sum", field: "cf:nope" } },
      { object: "task", groups: ["cf:anything"] },
      { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "pg_sleep", op: "is_true" }] }] } },
    ]) {
      expect((await bad(spec)).hint, JSON.stringify(spec)).toBe("report_builder:field");
    }
    expect((await bad({ object: "lead" }, { from: "2026-01-01" })).hint).toBe("report_builder:spec");
    expect((await bad({ object: "lead" }, { from: "2026-02-01", to: "2026-01-01" })).hint).toBe("report_builder:spec");
    expect((await bad({ object: "lead" }, { team_id: "x' or true" })).hint).toBe("report_builder:spec");
    // a bounded object reads its last max days of a longer range, and says so; a lead may read ten years
    const cut = (await run(owner.id, org, { object: "meeting" }, { from: "2025-01-01", to: "2026-01-02" })) as Answer & { period?: unknown; period_cut?: boolean };
    expect(cut).toMatchObject({ period: { from: "2025-01-02", to: "2026-01-02" }, period_cut: true });
    const whole = (await run(owner.id, org, { object: "lead" }, { from: "2020-01-01", to: "2026-01-01" })) as Answer & { period?: unknown };
    expect(whole.allowed).toBe(true);
    expect(whole.period).toBeNull();
    // a stored text is a day only when it is a real one, never year 0 (app.report_builder_date)
    const asDate = (t: string) => asAdmin(async (q) => (await one<{ d: string | null }>(q, "select app.report_builder_date($1)::text as d", [t])).d);
    expect(await asDate("2024-02-29")).toBe("2024-02-29");
    for (const t of ["2026-02-29", "2026-02-31", "0000-01-01", "2026-13-01", "2026-1-01", "x"]) expect(await asDate(t), t).toBeNull();
  });

  it("custom fields: an active number field sums and a select field groups; a switched-off field is unknown", async () => {
    await asUser(owner.id, (q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options)
         values ($1, 'lead', 'units', 'יחידות', 'number', '[]'), ($1, 'lead', 'size', 'גודל', 'select', '["S", "L"]')`,
        [org],
      ),
    );
    await asAdmin((q) =>
      q(`update public.leads set custom_fields = case when full_name = 'דנה כהן' then '{"units": 3, "size": "S"}'::jsonb else '{"units": 4, "size": "L"}'::jsonb end
          where organization_id = $1 and owner_id = $2`, [org, owner.id]),
    );
    expect((await run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:units" } })).total).toBe(11);
    const bySize = await run(owner.id, org, { object: "lead", groups: ["cf:size"] });
    expect(valueOf(bySize.rows, "L")).toBe(2);
    expect(valueOf(bySize.rows, "S")).toBe(1);
    expect((await run(owner.id, org, { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:size", op: "is", value: "S" }] }] } })).total).toBe(1);
    // a stored date that is no real day (server or old data) reads as empty and never breaks the report (review M2)
    await asUser(owner.id, (q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'visit', 'ביקור', 'date')", [org]));
    await asAdmin((q) =>
      q(`update public.leads set custom_fields = custom_fields || case when full_name = 'דנה כהן' then '{"visit": "2026-02-31"}'::jsonb else '{"visit": "2026-03-05"}'::jsonb end
          where organization_id = $1 and owner_id = $2`, [org, owner.id]),
    );
    const byVisit = await run(owner.id, org, { object: "lead", groups: ["cf:visit:month"] });
    expect(valueOf(byVisit.rows, "2026-03-01")).toBe(2);
    expect(valueOf(byVisit.rows, null)).toBe(2);
    const before = await run(owner.id, org, { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:visit", op: "before", value: "2026-04-01" }] }] } });
    expect(before.total).toBe(2);
    await asUser(owner.id, (q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'units'", [org]));
    expect((await pgError(run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:units" } }))).hint).toBe("report_builder:field");
  });

  it("a number compares the period with the one before it", async () => {
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.leads set created_at = now() - interval '40 days' where organization_id = $1 and full_name = 'O''Brien'", [org]);
    });
    const r = await run(owner.id, org, { object: "lead", view: "number", period_days: 30 });
    expect(r.current).toBe(3);
    expect(r.previous).toBe(1);
    // the dashboard's dates replace the report's own period
    // business days, in the business zone (Asia/Jerusalem, the default): a UTC date is a day off after midnight in Israel
    // calendar days back from today in the business zone (subtracting 24-hour blocks crosses the daylight-saving change)
  const day = (d: number) => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
    const t = new Date(`${today}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() - d);
    return t.toISOString().slice(0, 10);
  };
    const ranged = await run(owner.id, org, { object: "lead", view: "number" }, { from: day(45), to: day(35) });
    expect(ranged.current).toBe(1);
    // and narrow the other views by the report's date field
    expect((await run(owner.id, org, { object: "lead" }, { from: day(45), to: day(35) })).total).toBe(1);
  });

  it("the dashboard's team filter takes the sub-teams; pipeline only on deals; the answer says what applied", async () => {
    const r = await run(owner.id, org, { object: "lead" }, { team_id: teamA });
    expect(r.total).toBe(2);
    expect(r.team_applied).toBe(true);
    expect((await run(owner.id, org, { object: "lead" }, { team_id: teamB })).total).toBe(1);
    const meeting = await run(owner.id, org, { object: "meeting" }, { team_id: teamA });
    expect(meeting.team_applied).toBe(false);
    const { pipelineId, stages } = await defaultPipeline(org);
    await asUser(owner.id, (q) =>
      q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot) values ($1, 'עסקה', $2, $3, 50000)", [org, pipelineId, stages[0].id]),
    );
    const deals = await run(owner.id, org, { object: "deal", groups: ["stage"], metric: { fn: "sum", field: "amount" } }, { pipeline_id: pipelineId });
    expect(deals.pipeline_applied).toBe(true);
    expect(deals.total).toBe(50000);
    expect(deals.rows?.[0].l1).toBeTruthy();
    expect((await run(owner.id, org, { object: "deal" }, { pipeline_id: "00000000-0000-4000-8000-000000000000" })).total).toBe(0);
  });

  it("at most 200 groups, with `more`", async () => {
    await asAdmin(async (q) => {
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and is_default", [org])).id;
      await q(
        "insert into public.leads (organization_id, status_id, full_name, campaign, owner_id) select $1, $2, 'ליד ' || g, 'ק' || g, $3 from generate_series(1, 230) g",
        [org, status, other.id],
      );
    });
    const r = await run(owner.id, org, { object: "lead", groups: ["campaign"] });
    expect(r.rows).toHaveLength(200);
    expect(r.more).toBe(true);
    expect(r.total).toBe(234);
    expect((await run(other.id, org, { object: "lead", groups: ["campaign"] })).rows).toHaveLength(200);
  });
});

describe("saved reports and dashboards", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U;
  let org: string;
  const spec = JSON.stringify({ object: "lead", view: "table", groups: ["status"] });

  const insertReport = (user: string, name: string, roles: string[] = [], body = spec) =>
    asUser(user, async (q) => (await one<{ id: string }>(q, "insert into public.custom_reports (organization_id, name, spec, shared_roles) values ($1, $2, $3, $4) returning id", [org, name, body, roles])).id);
  const seen = (user: string, table: string) => asUser(user, (q) => count(q, `select 1 from public.${table} where organization_id = $1`, [org]));

  beforeAll(async () => {
    owner = await createUser("rbs-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "rbs-admin");
    manager = await addMember(org, owner.id, "manager", "rbs-manager");
    member = await addMember(org, owner.id, "member", "rbs-member");
    viewer = await addMember(org, owner.id, "viewer", "rbs-viewer");
    outsider = await createUser("rbs-outsider");
  });

  it("owners and admins save reports; the spec is checked on save; others cannot write", async () => {
    await insertReport(owner.id, "לידים לפי סטטוס");
    await insertReport(admin.id, "של המנהלים", ["manager"]);
    const e = await pgError(insertReport(owner.id, "שבור", [], JSON.stringify({ object: "lead", groups: ["nope"] })));
    expect(e.code).toBe("22023");
    for (const u of [manager, member, viewer, outsider]) {
      expect((await pgError(insertReport(u.id, `של ${u.email}`))).code, u.email).toBe("42501");
    }
    expect((await pgError(insertReport(owner.id, "x", ["owner"]))).code).toBe("23514");
    // created_by is the session's
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select created_by as c from public.custom_reports where name = 'של המנהלים'")).c)).toBe(admin.id);
  });

  it("a report is read by owners and admins, and by the roles it is shared with", async () => {
    expect(await seen(owner.id, "custom_reports")).toBe(2);
    expect(await seen(admin.id, "custom_reports")).toBe(2);
    expect(await seen(manager.id, "custom_reports")).toBe(1);
    expect(await seen(member.id, "custom_reports")).toBe(0);
    expect(await seen(viewer.id, "custom_reports")).toBe(0);
    expect(await seen(outsider.id, "custom_reports")).toBe(0);
    // a member cannot change or remove one they read
    const id = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.custom_reports where name = 'של המנהלים'")).id);
    expect(await asUser(manager.id, async (q) => (await q("update public.custom_reports set name = 'x' where id = $1", [id])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("delete from public.custom_reports where id = $1", [id])).rowCount)).toBe(0);
    expect(await asUser(admin.id, async (q) => (await q("update public.custom_reports set shared_roles = '{manager,member}' where id = $1", [id])).rowCount)).toBe(1);
    expect(await seen(member.id, "custom_reports")).toBe(1);
    // a bad spec is refused on update too
    expect((await pgError(asUser(admin.id, (q) => q("update public.custom_reports set spec = '{\"object\": \"x\"}' where id = $1", [id])))).code).toBe("22023");
  });

  it("the plan flag and the allowance (max_custom_reports)", async () => {
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = '{\"max_custom_reports\": 3}' where organization_id = $1", [org]));
    await insertReport(owner.id, "שלישי");
    expect((await pgError(insertReport(owner.id, "רביעי"))).hint).toBe("limit:max_custom_reports");
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = '{}', feature_overrides = '{\"custom_reports\": false}' where organization_id = $1", [org]));
    expect((await pgError(insertReport(owner.id, "חמישי"))).hint).toBe("feature:custom_reports");
    // an outsider learns nothing about the plan: RLS answers
    expect((await pgError(insertReport(outsider.id, "חמישי"))).code).toBe("42501");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
  });

  it("a dashboard shares its reports with the roles it is shared with; widgets follow their dashboard", async () => {
    const reportId = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.custom_reports where name = 'לידים לפי סטטוס'")).id);
    const dash = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.dashboards (organization_id, name, shared_roles) values ($1, 'הבוקר', '{viewer}') returning id", [org])).id);
    await asUser(owner.id, (q) => q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id, position, width) values ($1, $2, $3, 0, 2)", [org, dash, reportId]));
    expect(await seen(viewer.id, "dashboards")).toBe(1);
    expect(await seen(viewer.id, "dashboard_widgets")).toBe(1);
    // the widget's report is readable through the dashboard
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.custom_reports where id = $1", [reportId]))).toBe(1);
    expect(await seen(manager.id, "dashboards")).toBe(0);
    expect(await seen(manager.id, "dashboard_widgets")).toBe(0);
    expect(await asUser(manager.id, (q) => count(q, "select 1 from public.custom_reports where id = $1", [reportId]))).toBe(0);
    expect(await seen(outsider.id, "dashboard_widgets")).toBe(0);
    // nobody but owners and admins writes a dashboard or its widgets
    for (const u of [manager, member, viewer]) {
      expect((await pgError(asUser(u.id, (q) => q("insert into public.dashboards (organization_id, name) values ($1, 'x')", [org])))).code).toBe("42501");
      expect((await pgError(asUser(u.id, (q) => q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3)", [org, dash, reportId])))).code).toBe("42501");
      expect(await asUser(u.id, async (q) => (await q("update public.dashboard_widgets set width = 1 where dashboard_id = $1", [dash])).rowCount)).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.dashboard_widgets where dashboard_id = $1", [dash])).rowCount)).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("update public.dashboards set name = 'x' where id = $1", [dash])).rowCount)).toBe(0);
      expect(await asUser(u.id, async (q) => (await q("delete from public.dashboards where id = $1", [dash])).rowCount)).toBe(0);
    }
    expect(await asUser(admin.id, async (q) => (await q("update public.dashboard_widgets set position = 3 where dashboard_id = $1", [dash])).rowCount)).toBe(1);
    // the viewer runs the widget's report with their own rights
    expect((await run(viewer.id, org, JSON.parse(spec))).allowed).toBe(true);
  });

  it("without the key a report, a dashboard or a widget cannot be edited, only renamed or deleted (RVW-150)", async () => {
    const reportId = await insertReport(owner.id, "בלי מפתח");
    const dash = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.dashboards (organization_id, name) values ($1, 'בלי מפתח') returning id", [org])).id);
    const widget = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3) returning id", [org, dash, reportId])).id);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"custom_reports\": false, \"dashboards\": false}' where organization_id = $1", [org]));
    try {
      expect((await pgError(asUser(admin.id, (q) => q("update public.custom_reports set spec = $2 where id = $1", [reportId, JSON.stringify({ object: "lead", view: "table", groups: ["owner"] })])))).hint).toBe("feature:custom_reports");
      expect((await pgError(asUser(owner.id, (q) => q("update public.custom_reports set shared_roles = '{manager}' where id = $1", [reportId])))).hint).toBe("feature:custom_reports");
      expect((await pgError(asUser(owner.id, (q) => q("update public.dashboards set shared_roles = '{viewer}' where id = $1", [dash])))).hint).toBe("feature:dashboards");
      expect((await pgError(asUser(owner.id, (q) => q("update public.dashboard_widgets set position = 7 where id = $1", [widget])))).hint).toBe("feature:dashboards");
      // a member is answered by RLS (0 rows), never told the plan state
      expect(await asUser(manager.id, async (q) => (await q("update public.dashboards set name = 'x' where id = $1", [dash])).rowCount)).toBe(0);
      // a rename of a report or a dashboard, and deleting, never need the key
      expect(await asUser(owner.id, async (q) => (await q("update public.custom_reports set name = 'בלי מפתח 2' where id = $1", [reportId])).rowCount)).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("update public.dashboards set name = 'אחר' where id = $1", [dash])).rowCount)).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("delete from public.dashboard_widgets where id = $1", [widget])).rowCount)).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("delete from public.dashboards where id = $1", [dash])).rowCount)).toBe(1);
      expect(await asUser(owner.id, async (q) => (await q("delete from public.custom_reports where id = $1", [reportId])).rowCount)).toBe(1);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
    }
  });

  it("dashboards need their plan flag; at most 20 widgets on one", async () => {
    const reportId = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.custom_reports where name = 'לידים לפי סטטוס'")).id);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"dashboards\": false}' where organization_id = $1", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.dashboards (organization_id, name) values ($1, 'x')", [org])))).hint).toBe("feature:dashboards");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
    const dash = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.dashboards (organization_id, name) values ($1, 'גדול') returning id", [org])).id);
    await asUser(owner.id, async (q) => {
      for (let i = 0; i < 20; i++) await q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id, position) values ($1, $2, $3, $4)", [org, dash, reportId, i]);
    });
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.dashboard_widgets (organization_id, dashboard_id, report_id) values ($1, $2, $3)", [org, dash, reportId])))).hint).toBe("dashboard_widgets:max");
    // removing a report removes its widgets
    await asUser(owner.id, (q) => q("delete from public.custom_reports where id = $1", [reportId]));
    expect(await asAdmin((q) => count(q, "select 1 from public.dashboard_widgets where report_id = $1", [reportId]))).toBe(0);
  });
});

describe("speed", () => {
  const BOUND_MS = 4000;
  let owner: U, member: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("rbp-owner");
    org = await createOrg(owner.id, "עסק גדול");
    member = await addMember(org, owner.id, "member", "rbp-member");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const statuses = (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 order by position", [org])).rows.map((r) => r.id);
      await q(
        `insert into public.leads (organization_id, status_id, full_name, campaign, budget_agorot, owner_id, created_at, updated_at)
         select $1, ($2::uuid[])[1 + g % array_length($2::uuid[], 1)], 'ליד ' || g, 'ק' || (g % 40), g * 100,
                case when g % 5 = 0 then $4::uuid else $3::uuid end, now() - (g % 400) * interval '1 day', now()
           from generate_series(1, 20000) g`,
        [org, statuses, owner.id, member.id],
      );
    });
    await asAdmin((q) => q("analyze public.leads"));
  }, FIXTURE_TIMEOUT_MS);

  it.each([
    ["owner", () => owner, 20000],
    ["member (own visibility)", () => member, 4000],
  ])("%s: 20,000 leads by status and month, with a filter, within the bound", async (_name, who, expected) => {
    const spec = {
      object: "lead",
      groups: ["status", "created:month"],
      metric: { fn: "sum", field: "budget" },
      filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "name", op: "contains", value: "ליד" }] }] },
    };
    const started = Date.now();
    const r = await run(who().id, org, spec);
    const took = Date.now() - started;
    console.info(`RPT-04 run, ${_name}: ${took} ms`);
    expect(r.allowed).toBe(true);
    const counted = await run(who().id, org, { object: "lead" });
    expect(counted.total).toBe(expected);
    expect(took).toBeLessThan(BOUND_MS);
  });
});

// Review H1: tasks and meetings are read through a per-row rule, so they always read one range of their own
// date field (at most 366 days) through an (organization_id, <date>) index. 50,000 of each over two years, analyzed.
describe("speed of the bounded objects", () => {
  // The CI runner is about twice as slow as a local run (a meeting year for an 'own' member: ~2 s locally, ~4 s on CI);
  // the bound that matters is the hosted 8 s statement limit, so the test leaves CI headroom below it.
  const BOUND_MS = 6000;
  let owner: U, member: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("rbb-owner");
    org = await createOrg(owner.id, "עסק עמוס");
    member = await addMember(org, owner.id, "member", "rbb-member");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const status = (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and is_default", [org])).id;
      await q(
        `insert into public.leads (organization_id, status_id, full_name, owner_id)
         select $1, $2, 'ליד ' || g, case when g % 5 = 0 then $4::uuid else $3::uuid end from generate_series(1, 1000) g`,
        [org, status, owner.id, member.id],
      );
      await q(
        `insert into public.meetings (organization_id, title, starts_at, ends_at, status, owner_id, created_by, buffer_before_minutes, buffer_after_minutes)
         select $1, 'פגישה', now() + ((g % 730) - 365) * interval '1 day', now() + ((g % 730) - 365) * interval '1 day' + interval '1 hour',
                case when g % 4 = 0 then 'held' else 'planned' end, case when g % 5 = 0 then $3::uuid else $2::uuid end,
                case when g % 5 = 0 then $3::uuid else $2::uuid end, 0, 0
           from generate_series(1, 50000) g`,
        [org, owner.id, member.id],
      );
      await q(
        `insert into public.tasks (organization_id, title, owner_id, created_by, created_at, updated_at, due_at)
         select $1, 'משימה', case when g % 5 = 0 then $3::uuid else $2::uuid end, $2::uuid,
                now() - (g % 730) * interval '1 day', now(), now() + (g % 30) * interval '1 day'
           from generate_series(1, 50000) g`,
        [org, owner.id, member.id],
      );
    });
    await asAdmin((q) => q("analyze public.leads, public.meetings, public.tasks"));
  }, FIXTURE_TIMEOUT_MS);

  // business days, in the business zone (the default Asia/Jerusalem)
  // calendar days back from today in the business zone (subtracting 24-hour blocks crosses the daylight-saving change)
  const day = (d: number) => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
    const t = new Date(`${today}T12:00:00Z`);
    t.setUTCDate(t.getUTCDate() - d);
    return t.toISOString().slice(0, 10);
  };

  it("a bounded report says its period and reads only that range", async () => {
    const r = await run(owner.id, org, { object: "task", groups: ["status"] });
    expect(r.allowed).toBe(true);
    expect(r).toMatchObject({ period: { from: day(29), to: day(0) } });
    // 30 of the 730 days
    expect(Number(r.total)).toBeGreaterThan(1500);
    expect(Number(r.total)).toBeLessThan(2600);
    // the lists stay unbounded
    expect((await run(owner.id, org, { object: "lead" }) as Answer & { period?: unknown }).period).toBeNull();
  });

  it.each([
    ["meeting", { object: "meeting", groups: ["status", "owner"] }],
    ["task", { object: "task", groups: ["created:week", "owner"] }],
    // a number reads its period and the one before: half the days each (delta review), meetings in both
    ["meeting number", { object: "meeting", view: "number" }],
    ["task number", { object: "task", view: "number", metric: { fn: "count" } }],
  ])("%s: the report's period and a full year, as the owner and as an 'own' member, within the bound", async (name, spec) => {
    for (const [who, user] of [["owner", owner], ["member", member]] as const) {
      for (const [range, filters] of [["30 days", {}], ["a year asked", { from: day(365), to: day(0) }]] as const) {
        const started = Date.now();
        const r = await run(user.id, org, spec, filters);
        const took = Date.now() - started;
        const number = (spec as { view?: string }).view === "number";
        console.info(`RPT-04 ${name}, ${who}, ${range}: ${took} ms, ${number ? `current ${r.current}, previous ${r.previous}` : `total ${r.total}`}`);
        expect(r.allowed).toBe(true);
        if (number) {
          // both periods hold records; a year asked is cut to its last 183 days (and the 183 before them)
          expect(Number(r.current)).toBeGreaterThan(0);
          expect(Number(r.previous)).toBeGreaterThan(0);
          const answer = r as Answer & { period?: { from: string; to: string }; period_cut?: boolean };
          if (range === "a year asked") expect(answer).toMatchObject({ period: { from: day(182), to: day(0) }, period_cut: true });
          else expect(answer.period_cut).toBe(false);
        } else {
          expect(Number(r.total)).toBeGreaterThan(0);
        }
        expect(took, `${name} ${who} ${range}`).toBeLessThan(BOUND_MS);
      }
    }
  });
});
