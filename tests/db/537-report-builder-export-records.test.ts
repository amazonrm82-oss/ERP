import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, pgError, type Query } from "./helpers";

afterAll(closePool);

// RPT-04 export, owner answers (853) ב and (855) ב (migration 021625): the records behind a saved builder report
// (public.custom_report_records, invoker: RLS decides, the run's own filter and period, at most 10,000) and the audit entry of
// its file (public.custom_report_file_log: the records count, and a PDF counted in max_pdf_per_month through app.pdf_take).

type U = { id: string };
type Item = { id: string; k1: string | null; l1: string | null; k2: string | null; l2: string | null };
type Records = { allowed: boolean; object?: string; groups?: Array<{ key: string; kind: string; bucket: string | null }>; items?: Item[]; more?: boolean };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const records = (user: string, org: string, spec: unknown, filters: unknown = {}) =>
  asUser(user, async (q) =>
    (await one<{ r: Records }>(q, "select public.custom_report_records($1, $2, $3) as r", [org, JSON.stringify(spec), JSON.stringify(filters)])).r,
  );

describe("the records behind a builder report", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  const names = new Map<string, string>();

  beforeAll(async () => {
    owner = await createUser("rbr-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "rbr-member");
    outsider = await createUser("rbr-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    const status = await defaultLeadStatus(org);
    const otherStatus = await defaultLeadStatus(otherOrg);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify({ custom_reports: true })]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      const rows = await q<{ id: string; full_name: string }>(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, created_at) values
           ($1, $2, 'ישן', $3, now() - interval '40 days'),
           ($1, $2, 'אמצעי', $3, now() - interval '5 days'),
           ($1, $2, 'חדש', $4, now() - interval '1 day'),
           ($1, $2, 'מחוק', $3, now() - interval '2 days')
         returning id, full_name`,
        [org, status, owner.id, member.id],
      );
      for (const r of rows.rows) names.set(r.id, r.full_name);
      await q("update public.leads set deleted_at = now() where organization_id = $1 and full_name = 'מחוק'", [org]);
      await q("insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'זר', $3)", [otherOrg, otherStatus, outsider.id]);
      await q(
        `insert into public.tasks (organization_id, title, owner_id, created_at) values
           ($1, 'משימה חדשה', $2, now() - interval '3 days'), ($1, 'משימה ישנה', $2, now() - interval '400 days')`,
        [org, owner.id],
      );
    });
  });

  const named = (r: Records) => (r.items ?? []).map((i) => names.get(i.id) ?? i.id);

  it("lists the run's records, newest first by the date field, never a binned one or another business's", async () => {
    const r = await records(owner.id, org, { object: "lead" });
    expect(r).toMatchObject({ allowed: true, object: "lead", more: false });
    expect(named(r)).toEqual(["חדש", "אמצעי", "ישן"]);
  });

  it("RLS decides: a member with 'own' visibility lists only the records they read", async () => {
    expect(named(await records(member.id, org, { object: "lead" }))).toEqual(["חדש"]);
  });

  it("the report's filter and the dashboard's dates apply as in the run", async () => {
    const filtered = await records(owner.id, org, {
      object: "lead",
      filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "owner", op: "is", value: owner.id }] }] },
    });
    expect(named(filtered)).toEqual(["אמצעי", "ישן"]);
    const today = new Date().toISOString().slice(0, 10);
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
    expect(named(await records(owner.id, org, { object: "lead" }, { from: weekAgo, to: today }))).toEqual(["חדש", "אמצעי"]);
  });

  it("a number view lists its current period only (30 days by default)", async () => {
    expect(named(await records(owner.id, org, { object: "lead", view: "number" }))).toEqual(["חדש", "אמצעי"]);
  });

  it("a bounded object reads its own range: tasks of the report's period only", async () => {
    const r = await records(owner.id, org, { object: "task" });
    expect(r.items).toHaveLength(1);
  });

  it("(859) א: each record carries its group keys and names, as the run groups them", async () => {
    const r = await records(owner.id, org, { object: "lead", groups: ["status", "created:month"] });
    expect(r.groups).toEqual([
      { key: "status", kind: "select", bucket: null },
      { key: "created:month", kind: "date", bucket: "month" },
    ]);
    const statusName = await asAdmin(async (q) =>
      (await one<{ name: string; id: string }>(q, "select s.name, s.id from public.lead_statuses s join public.leads l on l.status_id = s.id where l.organization_id = $1 limit 1", [org])),
    );
    for (const item of r.items ?? []) {
      expect(item.k1).toBe(statusName.id);
      expect(item.l1).toBe(statusName.name);
      expect(item.k2).toMatch(/^\d{4}-\d{2}-01$/);
      expect(item.l2).toBeNull();
    }
    // no groups: the keys are empty
    const plain = await records(owner.id, org, { object: "lead" });
    expect(plain.groups).toEqual([]);
    expect(plain.items?.[0]).toMatchObject({ k1: null, l1: null, k2: null, l2: null });
  });

  it("a non-member, and a business without the plan flag, get allowed false", async () => {
    expect(await records(outsider.id, org, { object: "lead" })).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: false })]));
    expect(await records(owner.id, org, { object: "lead" })).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: true })]));
  });

  it("a bad spec is refused by the run's own compile", async () => {
    expect((await pgError(records(owner.id, org, { object: "nothing" }))).hint).toBe("report_builder:spec");
  });

  it("is security invoker, stable, with a pinned search path and no jit; anon may not run it", async () => {
    const fn = await asAdmin(async (q) =>
      one<{ definer: boolean; volatile: string; config: string[]; anon: boolean; authed: boolean }>(
        q,
        `select p.prosecdef as definer, p.provolatile as volatile, p.proconfig as config,
                has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as authed
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'custom_report_records'`,
      ),
    );
    expect(fn).toEqual({ definer: false, volatile: "s", config: ['search_path=""', "jit=off"], anon: false, authed: true });
  });
});

describe("a group name the viewer may not read", () => {
  it("a user group's name comes back null for a profile the viewer cannot read (RLS on profiles decides)", async () => {
    const owner = await createUser("rbr-rls-owner");
    const org = await createOrg(owner.id, "עסק פרופילים");
    const stranger = await createUser("rbr-rls-stranger");
    await createOrg(stranger.id, "עסק של זר");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: true })]);
      await q("insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'שלי', $3)", [org, status, owner.id]);
      // old data: a lead still naming someone who shares no business with the viewer (written past the triggers)
      await q("set local session_replication_role = replica");
      await q("insert into public.leads (organization_id, status_id, full_name, owner_id) values ($1, $2, 'של זר', $3)", [org, status, stranger.id]);
    });
    const r = await records(owner.id, org, { object: "lead", groups: ["owner"] });
    const byOwner = new Map((r.items ?? []).map((i) => [i.k1, i.l1]));
    expect(byOwner.get(stranger.id)).toBeNull();
    const ownName = await asAdmin(async (q) => (await one<{ n: string }>(q, "select full_name as n from public.profiles where id = $1", [owner.id])).n);
    expect(byOwner.get(owner.id)).toBe(ownName);
  });
});

describe("the 10,000 cap of the records sheet", () => {
  it("lists the first 10,000 and says there are more", async () => {
    const owner = await createUser("rbr-cap-owner");
    const org = await createOrg(owner.id, "עסק גדול");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: true })]);
      await q("set local session_replication_role = replica");
      await q(
        "insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, $2, 'ליד ' || g, $3 from generate_series(1, 10001) g",
        [org, status, owner.id],
      );
    });
    const r = await records(owner.id, org, { object: "lead" });
    expect(r.more).toBe(true);
    expect(r.items).toHaveLength(10000);
    await asAdmin((q) => q("update public.leads set deleted_at = now() where organization_id = $1 and full_name = 'ליד 1'", [org]));
    const exact = await records(owner.id, org, { object: "lead" });
    expect(exact.more).toBe(false);
    expect(exact.items).toHaveLength(10000);
  });
});

describe("the audit entry of a builder report's file: records and PDF", () => {
  let owner: U, member: U;
  let org: string;
  let report: string;
  const log = (user: string, rows: number, format: string, recordsCount: number | null) =>
    asUser(user, (q) => q("select public.custom_report_file_log($1, $2, $3, $4, $5)", [org, report, rows, format, recordsCount]));
  const lastEntry = () =>
    asAdmin(async (q) =>
      one<{ changes: Record<string, unknown> }>(q, "select changes from public.audit_log where organization_id = $1 and action = 'export' order by created_at desc, id desc limit 1", [org]),
    );
  const entries = () => asAdmin(async (q) => Number((await one<{ n: string }>(q, "select count(*) as n from public.audit_log where organization_id = $1 and action = 'export'", [org])).n));
  const produced = () =>
    asAdmin(async (q) => Number((await one<{ n: string | null }>(q, "select coalesce(sum(produced), 0) as n from app.pdf_months where organization_id = $1", [org]))?.n ?? 0));

  beforeAll(async () => {
    owner = await createUser("rbrx-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "rbrx-member");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2, limit_overrides = $3 where organization_id = $1", [
        org,
        JSON.stringify({ custom_reports: true }),
        JSON.stringify({ max_pdf_per_month: 2 }),
      ]),
    );
    report = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_reports (organization_id, name, spec, shared_roles) values ($1, 'לידים', $2, '{member}') returning id", [org, JSON.stringify({ object: "lead", groups: ["status"] })])).id,
    );
  });

  it("an Excel or CSV file keeps the records count beside the rows and the report's key", async () => {
    await log(owner.id, 4, "xlsx", 123);
    expect((await lastEntry()).changes).toEqual({ kind: "custom_report", report, rows: 4, format: "xlsx", records: 123 });
    await log(owner.id, 4, "csv", 0);
    expect((await lastEntry()).changes).toEqual({ kind: "custom_report", report, rows: 4, format: "csv", records: 0 });
  });

  it("021624's name stays a wrapper for the live code (no records count); both are definer, anon may not run them", async () => {
    await asUser(owner.id, (q) => q("select public.custom_report_export_log($1, $2, $3, 'csv')", [org, report, 2]));
    expect((await lastEntry()).changes).toEqual({ kind: "custom_report", report, rows: 2, format: "csv" });
    const fns = await asAdmin(async (q) =>
      (
        await q<{ name: string; definer: boolean; config: string[]; anon: boolean; authed: boolean }>(
          `select p.proname as name, p.prosecdef as definer, p.proconfig as config, has_function_privilege('anon', p.oid, 'execute') as anon,
                  has_function_privilege('authenticated', p.oid, 'execute') as authed
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('custom_report_export_log', 'custom_report_file_log') order by 1`,
        )
      ).rows,
    );
    expect(fns).toEqual([
      { name: "custom_report_export_log", definer: true, config: ['search_path=""'], anon: false, authed: true },
      { name: "custom_report_file_log", definer: true, config: ['search_path=""'], anon: false, authed: true },
    ]);
  });

  it("more than 10,000 records, a negative count, or records on a PDF are refused", async () => {
    expect((await pgError(log(owner.id, 1, "xlsx", 10001))).code).toBe("22023");
    expect((await pgError(log(owner.id, 1, "csv", -1))).code).toBe("22023");
    expect((await pgError(log(owner.id, 1, "pdf", 3))).code).toBe("22023");
  });

  it("a PDF counts one production of the month's quota; over it the hint and no entry, nothing counted", async () => {
    const before = await produced();
    const n = await entries();
    await log(owner.id, 3, "pdf", null);
    expect(await produced()).toBe(before + 1);
    expect((await lastEntry()).changes).toEqual({ kind: "custom_report", report, rows: 3, format: "pdf" });
    await log(member.id, 3, "pdf", null).catch((e: unknown) => e);
    // the member has no export right: refused before the quota, nothing counted
    expect(await produced()).toBe(before + 1);
    await log(owner.id, 3, "pdf", null);
    expect(await produced()).toBe(before + 2);
    const refused = await pgError(log(owner.id, 3, "pdf", null));
    expect(refused.hint).toBe("limit:max_pdf_per_month");
    expect(await produced()).toBe(before + 2);
    expect(await entries()).toBe(n + 2);
  });

  it("a member without the export right never writes an entry", async () => {
    expect((await pgError(log(member.id, 1, "csv", 1))).code).toBe("42501");
  });
});
