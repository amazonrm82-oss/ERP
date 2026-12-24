import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, pgError, type Query } from "./helpers";

afterAll(closePool);

// RPT-04 completions: formula and roll-up fields (FLD-12) in the report builder, read from their STORED values under the
// stored tables' own select policies; and the audit entry of a saved report's file (public.custom_report_export_log).

type U = { id: string };
type Answer = { allowed: boolean; total?: number | string | null; metric?: { fn: string; money: boolean }; current?: number | null };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const run = (user: string, org: string, spec: unknown) =>
  asUser(user, async (q) => (await one<{ r: Answer }>(q, "select public.custom_report_run($1, $2, '{}'::jsonb) as r", [org, JSON.stringify(spec)])).r);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// a stored row current for the type's generation (as after a refresh)
const setStored = (org: string, table: "stored_formula_values" | "stored_rollup_values", leadName: string, fields: Record<string, number>) =>
  asAdmin((q) =>
    q(
      `update public.${table} s set fields = $3::jsonb, stale_since = null,
              generation = (select st.generation from public.computed_field_states st where st.organization_id = $1 and st.object_type = 'lead')
              ${table === "stored_formula_values" ? ", computed_on = app.computed_today($1)" : ""}
        where s.organization_id = $1 and s.lead_id = (select l.id from public.leads l where l.organization_id = $1 and l.full_name = $2)`,
      [org, leadName, JSON.stringify(fields)],
    ),
  );

describe("computed fields in the report builder", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;

  beforeAll(async () => {
    owner = await createUser("rbc-owner");
    org = await createOrg(owner.id);
    member = await addMember(org, owner.id, "member", "rbc-member");
    outsider = await createUser("rbc-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [
        [org, otherOrg],
        JSON.stringify({ computed_fields: true, custom_reports: true }),
      ]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      await q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values
           ($1, 'lead', 'fx', 'נוסחה', 'formula', $2), ($1, 'lead', 'money_fx', 'נוסחה כספית', 'formula', $3),
           ($1, 'lead', 'rx', 'משימות פתוחות', 'rollup', $4), ($1, 'lead', 'num', 'מספור', 'autonumber', $5)`,
        [
          org,
          JSON.stringify({ kind: "formula", expression: "1", format: "number", decimals: 0 }),
          JSON.stringify({ kind: "formula", expression: "1", format: "currency", decimals: 0 }),
          JSON.stringify({ kind: "rollup", rollup: "open_tasks_count" }),
          JSON.stringify({ kind: "autonumber", prefix: "L-", start: 1 }),
        ],
      );
      // a roll-up of another type's list (old data; the definition check refuses it today), written past the triggers
      await q("set local session_replication_role = replica");
      await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, 'lead', 'bad_rx', 'סיכום שבור', 'rollup', $2)", [
        org,
        JSON.stringify({ kind: "rollup", rollup: "deals_count" }),
      ]);
      await q("set local session_replication_role = origin");
      await q(
        `insert into public.leads (organization_id, status_id, full_name, owner_id) values
           ($1, $2, 'א', $3), ($1, $2, 'ב', $3), ($1, $2, 'ג', $4), ($1, $2, 'ד', $3)`,
        [org, status, owner.id, member.id],
      );
    });
    await setStored(org, "stored_formula_values", "א", { fx: 10, money_fx: 1000 });
    await setStored(org, "stored_formula_values", "ב", { fx: 20, money_fx: 2000 });
    await setStored(org, "stored_formula_values", "ג", { fx: 5, money_fx: 500 });
    // ד: its stored value is stale (an input changed after it was worked out): empty
    await setStored(org, "stored_formula_values", "ד", { fx: 1000, money_fx: 1000 });
    await asAdmin((q) => q("update public.stored_formula_values s set stale_since = now() from public.leads l where l.id = s.lead_id and l.full_name = 'ד' and l.organization_id = $1", [org]));
    for (const [name, rx] of [["א", 1], ["ב", 2], ["ג", 3], ["ד", 4]] as const) await setStored(org, "stored_rollup_values", name, { rx });
  });

  it("a formula sums, averages and filters by its current stored value; a stale one is empty; money follows its format", async () => {
    const sum = await run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:fx" } });
    expect(num(sum.total)).toBe(35);
    expect(sum.metric?.money).toBe(false);
    const avg = await run(owner.id, org, { object: "lead", metric: { fn: "avg", field: "cf:fx" } });
    expect(num(avg.total)).toBeCloseTo(35 / 3, 2);
    const money = await run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:money_fx" } });
    expect(num(money.total)).toBe(3500);
    expect(money.metric?.money).toBe(true);
    const over = await run(owner.id, org, { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:fx", op: "gt", value: "7" }] }] } });
    expect(num(over.total)).toBe(2);
    const empty = await run(owner.id, org, { object: "lead", filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:fx", op: "empty" }] }] } });
    expect(num(empty.total)).toBe(1);
  });

  it("RLS decides: a member with 'own' visibility sums only the records they read", async () => {
    expect(num((await run(member.id, org, { object: "lead", metric: { fn: "sum", field: "cf:fx" } })).total)).toBe(5);
  });

  it("a roll-up sums for a viewer who sees every record, and reads empty for anyone else", async () => {
    expect(num((await run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:rx" } })).total)).toBe(10);
    expect(num((await run(member.id, org, { object: "lead", metric: { fn: "sum", field: "cf:rx" } })).total)).toBe(0);
    expect(num((await run(member.id, org, { object: "lead", metric: { fn: "avg", field: "cf:rx" } })).total)).toBeNull();
  });

  it("never a group; a roll-up outside the type's closed list and a running number are unknown fields", async () => {
    expect((await pgError(run(owner.id, org, { object: "lead", groups: ["cf:fx"] }))).hint).toBe("report_builder:spec");
    expect((await pgError(run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:bad_rx" } }))).hint).toBe("report_builder:field");
    expect((await pgError(run(owner.id, org, { object: "lead", metric: { fn: "sum", field: "cf:num" } }))).hint).toBe("report_builder:field");
  });

  it("the field helper stays invoker, and builds the stored read from quoted parts only", async () => {
    const field = await asUser(owner.id, async (q) => (await one<{ f: { expr: string; computed: string } }>(q, "select app.report_builder_field($1, 'lead', 'cf:fx') as f", [org])).f);
    expect(field.computed).toBe("formula");
    expect(field.expr).toContain("public.stored_formula_values");
    expect(field.expr).toContain("s.lead_id = t.id");
    const definer = await asAdmin(async (q) => (await one<{ d: boolean }>(q, "select p.prosecdef as d from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'report_builder_field'")).d);
    expect(definer).toBe(false);
  });
});

describe("the audit entry of a saved report's file", () => {
  let owner: U, manager: U, member: U, outsider: U;
  let org: string;
  let report: string;
  const log = (user: string, o: string, r: string, rows = 3, format = "csv") =>
    asUser(user, (q) => q("select public.custom_report_export_log($1, $2, $3, $4)", [o, r, rows, format]));

  beforeAll(async () => {
    owner = await createUser("rbx-owner");
    org = await createOrg(owner.id);
    manager = await addMember(org, owner.id, "manager", "rbx-manager");
    member = await addMember(org, owner.id, "member", "rbx-member");
    outsider = await createUser("rbx-outsider");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: true })]));
    report = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.custom_reports (organization_id, name, spec) values ($1, 'לידים לפי סטטוס', $2) returning id", [org, JSON.stringify({ object: "lead", groups: ["status"] })])).id,
    );
  });

  it("the owner's export writes one entry with the report's id, the rows and the format", async () => {
    await log(owner.id, org, report, 7, "xlsx");
    const entry = await asAdmin(async (q) =>
      one<{ actor_id: string; entity_type: string; entity_id: string; changes: Record<string, unknown> }>(
        q,
        "select actor_id, entity_type, entity_id, changes from public.audit_log where organization_id = $1 and action = 'export' order by created_at desc limit 1",
        [org],
      ),
    );
    expect(entry).toEqual({ actor_id: owner.id, entity_type: "custom_reports", entity_id: report, changes: { kind: "custom_report", report, rows: 7, format: "xlsx" } });
  });

  it("a manager exports only a report they read; a member without the export right and an outsider never", async () => {
    expect((await pgError(log(manager.id, org, report))).code).toBe("42501");
    await asUser(owner.id, (q) => q("update public.custom_reports set shared_roles = '{manager,member}' where id = $1", [report]));
    await log(manager.id, org, report);
    expect((await pgError(log(member.id, org, report))).code).toBe("42501");
    expect((await pgError(log(outsider.id, org, report))).code).toBe("42501");
    // a report id of no report of the business
    expect((await pgError(log(owner.id, org, "00000000-0000-0000-0000-000000000000"))).code).toBe("42501");
  });

  it("a bad format or count is refused; without the plan flag the feature hint", async () => {
    // 021625 added "pdf" (test 537); any other format is refused
    expect((await pgError(log(owner.id, org, report, 1, "zip"))).code).toBe("22023");
    expect((await pgError(log(owner.id, org, report, -1))).code).toBe("22023");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: false })]));
    expect((await pgError(log(owner.id, org, report))).hint).toBe("feature:custom_reports");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ custom_reports: true })]));
  });

  it("is definer with a pinned search path; anon may not run it", async () => {
    const fn = await asAdmin(async (q) =>
      one<{ definer: boolean; config: string[]; anon: boolean; authed: boolean }>(
        q,
        `select p.prosecdef as definer, p.proconfig as config, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authed
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'custom_report_export_log'`,
      ),
    );
    expect(fn).toEqual({ definer: true, config: ['search_path=""'], anon: false, authed: true });
  });
});

// The stored reads are one indexed lookup per record inside the invoker run: 20,000 leads within the builder's bound.
describe("speed of a computed metric", () => {
  const BOUND_MS = 4000;
  let owner: U, member: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("rbcp-owner");
    org = await createOrg(owner.id, "עסק גדול");
    member = await addMember(org, owner.id, "member", "rbcp-member");
    const status = await defaultLeadStatus(org);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ computed_fields: true, custom_reports: true })]);
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      await q(
        "insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, 'lead', 'fx', 'fx', 'formula', $2), ($1, 'lead', 'rx', 'rx', 'rollup', $3)",
        [org, JSON.stringify({ kind: "formula", expression: "1", format: "number", decimals: 0 }), JSON.stringify({ kind: "rollup", rollup: "open_tasks_count" })],
      );
      await q(
        `insert into public.leads (organization_id, status_id, full_name, owner_id, created_at, updated_at)
         select $1, $2, 'ליד ' || g, case when g % 5 = 0 then $3::uuid else $4::uuid end, now() - (g % 400) * interval '1 day', now()
           from generate_series(1, 20000) g`,
        [org, status, member.id, owner.id],
      );
      const gen = "(select st.generation from public.computed_field_states st where st.organization_id = $1 and st.object_type = 'lead')";
      await q(`update public.stored_formula_values s set fields = jsonb_build_object('fx', 2), stale_since = null, generation = ${gen}, computed_on = app.computed_today($1) where s.organization_id = $1`, [org]);
      await q(`update public.stored_rollup_values s set fields = jsonb_build_object('rx', 1), stale_since = null, generation = ${gen} where s.organization_id = $1`, [org]);
      await q("analyze public.leads");
      await q("analyze public.stored_formula_values");
      await q("analyze public.stored_rollup_values");
    });
  }, 180_000);

  it.each([
    ["owner", () => owner, 40000, 20000],
    ["member (own visibility)", () => member, 8000, 0],
  ])("%s: a sum of a formula and of a roll-up by status and month within the bound", async (name, who, formulaSum, rollupSum) => {
    const spec = (field: string) => ({ object: "lead", groups: ["status", "created:month"], metric: { fn: "sum", field } });
    const started = Date.now();
    const formula = await run(who().id, org, spec("cf:fx"));
    const tookFormula = Date.now() - started;
    const rollupStarted = Date.now();
    const rollup = await run(who().id, org, spec("cf:rx"));
    const tookRollup = Date.now() - rollupStarted;
    console.info(`RPT-04 computed metric, ${name}: formula ${tookFormula} ms, roll-up ${tookRollup} ms`);
    expect(num(formula.total)).toBe(formulaSum);
    expect(num(rollup.total)).toBe(rollupSum);
    expect(tookFormula).toBeLessThan(BOUND_MS);
    expect(tookRollup).toBeLessThan(BOUND_MS);
  });
});
