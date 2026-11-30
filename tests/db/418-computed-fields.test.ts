import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkFormula, evaluateFormula, parseFormula, roundHalfAway, type FormulaValueType } from "@/features/computed-fields/formula";

import fixture from "../unit/fixtures/computed-formulas.json";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";
import { migrationFile, rerunClosure } from "./rerun";

afterAll(closePool);

type Case = {
  name: string;
  expression: string;
  types?: Record<string, FormulaValueType>;
  values?: Record<string, number | string>;
  today?: string;
  result?: number | null;
  error?: string;
};

const FIELD = "insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed) values ($1, $2, $3, $4, $5, $6) returning id";

/** FLD-12: computed fields (owner (527) ב: plan key `computed_fields` from Pro up). */
describe("computed fields (FLD-12)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let member: { id: string };
  let other: { id: string };
  let org: string;
  let otherOrg: string;
  let status: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const addField = (userId: string, type: string, key: string, fieldType: string, computed: unknown) =>
    asUser(userId, async (q) => (await q<{ id: string }>(FIELD, [org, type, key, key, fieldType, JSON.stringify(computed)])).rows[0].id);
  const values = (userId: string, type: string, ids: string[]) =>
    asUser(userId, async (q) => (await q<{ v: Record<string, Record<string, number>> }>("select public.computed_field_values($1, $2, $3::uuid[]) as v", [org, type, ids])).rows[0].v);
  const stage = (kind: string) => pipeline.stages.find((s) => s.kind === kind)!.id;

  beforeAll(async () => {
    owner = await createUser("cf-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "cf-admin");
    member = await addMember(org, owner.id, "member", "cf-member");
    other = await createUser("cf-other");
    otherOrg = await createOrg(other.id, "עסק אחר");
    status = await defaultLeadStatus(org);
    pipeline = await defaultPipeline(org);
    await asAdmin((q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values
           ($1, 'deal', 'price', 'מחיר', 'currency', '[]'), ($1, 'deal', 'qty', 'כמות', 'number', '[]'),
           ($1, 'deal', 'start', 'התחלה', 'date', '[]'), ($1, 'deal', 'note', 'הערה', 'text', '[]'),
           ($1, 'lead', 'tier', 'דרג', 'select', '["א"]')`,
        [org],
      ),
    );
    await setFeatures({ computed_fields: true });
  });

  it("the plans hold the key of answer (527) ב, and the fallback is off", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'computed_fields')::boolean as on from public.plans")).rows);
    const byKey = new Map(rows.map((row) => [row.key, row.on]));
    expect([byKey.get("personal"), byKey.get("basic"), byKey.get("pro"), byKey.get("business")]).toEqual([false, false, true, true]);
    for (const row of rows) expect(row.on, row.key).not.toBeNull();
    expect(await asAdmin(async (q) => (await q<{ f: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'computed_fields')::boolean as f")).rows[0].f)).toBe(false);
  });

  it("the shared fixture: app.formula_parse / _check / _eval = formula.ts, tree for tree", async () => {
    for (const item of fixture as Case[]) {
      const sql = await asAdmin(async (q) =>
        (await q<{ p: { ast?: unknown; error?: string }; c: string | null; v: number | string | null }>(
          `select p, case when p ? 'ast' then app.formula_check(p -> 'ast', $2::jsonb) end as c,
                  case when p ? 'ast' and app.formula_check(p -> 'ast', $2::jsonb) is null
                       then round((app.formula_eval(p -> 'ast', $3::jsonb, $4::date) #>> '{}')::numeric, 6) end as v
             from app.formula_parse($1) p`,
          [item.expression, JSON.stringify(item.types ?? {}), JSON.stringify(item.values ?? {}), item.today ?? "2026-01-01"],
        )).rows[0],
      );
      const ts = parseFormula(item.expression);
      if ("error" in ts) {
        expect(sql.p, item.name).toEqual({ error: ts.error });
      } else {
        expect(sql.p.ast, item.name).toEqual(ts.ast);
        expect(sql.c, item.name).toBe(checkFormula(ts.ast, item.types ?? {}));
      }
      const got = sql.p.error ?? sql.c ?? null;
      if (item.error !== undefined) {
        expect(got, item.name).toBe(item.error);
      } else {
        expect(got, item.name).toBeNull();
        const value = sql.v === null ? null : Number(sql.v);
        expect(value, item.name).toBe(item.result ?? null);
        const local = evaluateFormula((ts as { ast: never }).ast, item.values ?? {}, item.today ?? "2026-01-01");
        expect(local === null ? null : roundHalfAway(local, 6), item.name).toBe(value);
      }
    }
  });

  it("checks a definition: settings, the formula against the fields, the roll-up list, the type and start fixed", async () => {
    const bad: Array<[string, string, unknown, string]> = [
      ["formula", "f1", { kind: "formula", expression: "{price} * {nope}", format: "currency", decimals: 2 }, "computed_field:formula"],
      ["formula", "f2", { kind: "formula", expression: "{note} + 1", format: "number", decimals: 0 }, "computed_field:formula"],
      ["formula", "f3", { kind: "formula", expression: "1 +", format: "number", decimals: 0 }, "computed_field:formula"],
      ["formula", "f4", { kind: "formula", expression: "1", format: "date", decimals: 0 }, "computed_field:invalid"],
      ["formula", "f5", { kind: "formula", expression: "1", format: "number", decimals: 5 }, "computed_field:invalid"],
      ["formula", "f6", { kind: "rollup", rollup: "contacts_count" }, "computed_field:invalid"],
      ["rollup", "r1", { kind: "rollup", rollup: "deals_won_amount" }, "computed_field:rollup"],
      ["autonumber", "n1", { kind: "autonumber", prefix: "12345678901", start: 1 }, "computed_field:invalid"],
      ["autonumber", "n2", { kind: "autonumber", prefix: "", start: 0 }, "computed_field:invalid"],
      ["text", "t1", { kind: "formula", expression: "1", format: "number", decimals: 0 }, "computed_field:invalid"],
    ];
    for (const [fieldType, key, computed, hint] of bad) {
      const error = await pgError(addField(admin.id, "deal", key, fieldType, computed));
      expect(error.hint, key).toBe(hint);
    }
    // a formula refusal names the code only
    const error = await pgError(addField(admin.id, "deal", "f7", "formula", { kind: "formula", expression: "{price} * {nope}", format: "number", decimals: 0 }));
    expect((error as { detail?: string }).detail).toBe("unknown_field");
    // no settings of a typed field
    expect((await pgError(asUser(admin.id, (q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, computed, is_required) values ($1, 'lead', 'n9', 'x', 'autonumber', $2, true)",
        [org, JSON.stringify({ kind: "autonumber", prefix: "", start: 1 })])))).hint).toBe("computed_field:settings");
    const id = await addField(admin.id, "lead", "num", "autonumber", { kind: "autonumber", prefix: "L-", start: 100 });
    expect((await pgError(asUser(admin.id, (q) => q("update public.field_definitions set field_type = 'number', computed = null where id = $1", [id])))).hint).toBe("custom_field:type_locked");
    expect((await pgError(asUser(admin.id, (q) => q("update public.field_definitions set computed = $2 where id = $1", [id, JSON.stringify({ kind: "autonumber", prefix: "L-", start: 5 })])))).hint).toBe("computed_field:start_fixed");
    // the prefix and the label may change
    await asUser(admin.id, (q) => q("update public.field_definitions set computed = $2, label = 'מספר ליד' where id = $1", [id, JSON.stringify({ kind: "autonumber", prefix: "ל-", start: 100 })]));
    // a plain field never turns computed
    expect((await pgError(asUser(admin.id, (q) => q("update public.field_definitions set field_type = 'formula' where organization_id = $1 and key = 'tier'", [org])))).hint).toBe("custom_field:type_locked");
    // members never write definitions
    expect((await pgError(addField(member.id, "lead", "m1", "rollup", { kind: "rollup", rollup: "open_tasks_count" }))).code).toBe("42501");
  });

  it("without the key: no new computed field, no change of its settings, no switch-on; renaming, switching off and deleting stay", async () => {
    const id = await addField(admin.id, "contact", "deals_n", "rollup", { kind: "rollup", rollup: "deals_count" });
    await setFeatures({ computed_fields: false });
    try {
      expect((await pgError(addField(admin.id, "contact", "deals_w", "rollup", { kind: "rollup", rollup: "deals_won_count" }))).hint).toBe("feature:computed_fields");
      expect((await pgError(asUser(admin.id, (q) => q("update public.field_definitions set computed = $2 where id = $1", [id, JSON.stringify({ kind: "rollup", rollup: "open_tasks_count" })])))).hint).toBe("feature:computed_fields");
      expect((await asUser(admin.id, (q) => q("update public.field_definitions set label = 'עסקאות' where id = $1", [id]))).rowCount).toBe(1);
      expect((await asUser(admin.id, (q) => q("update public.field_definitions set is_active = false where id = $1", [id]))).rowCount).toBe(1);
      expect((await pgError(asUser(admin.id, (q) => q("update public.field_definitions set is_active = true where id = $1", [id])))).hint).toBe("feature:computed_fields");
      expect((await asUser(admin.id, (q) => q("delete from public.field_definitions where id = $1", [id]))).rowCount).toBe(1);
    } finally {
      await setFeatures({ computed_fields: true });
    }
  });

  it("at most 20 computed fields per business and record type", async () => {
    for (let i = 0; i < 20; i += 1) await addField(admin.id, "company", `c${i}`, "rollup", { kind: "rollup", rollup: "contacts_count" });
    expect((await pgError(addField(admin.id, "company", "c20", "rollup", { kind: "rollup", rollup: "contacts_count" }))).hint).toBe("computed_fields:max");
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and object_type = 'company'", [org]));
  });

  it("running numbers: given on insert from the start, never changed, refused to a person, not stored for formulas", async () => {
    // the field num (lead, start 100) exists from the definition test
    const lead1 = await asUser(member.id, async (q) => (await q<{ id: string; cf: Record<string, unknown> }>(
      "insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'א') returning id, custom_fields as cf", [org, status])).rows[0]);
    const lead2 = await asUser(member.id, async (q) => (await q<{ id: string; cf: Record<string, unknown> }>(
      "insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ב') returning id, custom_fields as cf", [org, status])).rows[0]);
    expect([lead1.cf.num, lead2.cf.num]).toEqual([100, 101]);
    // a person may not set or change it
    expect((await pgError(asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, 'ג', '{\"num\": 5}')", [org, status])))).hint).toBe("custom_field:computed");
    expect((await pgError(asUser(member.id, (q) => q("update public.leads set custom_fields = '{\"$merge\": {\"num\": 7}}' where id = $1", [lead1.id])))).hint).toBe("custom_field:computed");
    // another field's change keeps it; a server write cannot change or remove it either
    await asUser(member.id, (q) => q("update public.leads set custom_fields = '{\"$merge\": {\"tier\": \"א\"}}' where id = $1", [lead1.id]));
    await asAdmin((q) => q("update public.leads set custom_fields = '{\"num\": 1, \"ghost\": 3}' where id = $1", [lead2.id]));
    const stored = await asAdmin(async (q) => (await q<{ id: string; cf: Record<string, unknown> }>("select id, custom_fields as cf from public.leads where id = any($1::uuid[]) order by full_name", [[lead1.id, lead2.id]])).rows);
    expect(stored[0].cf).toEqual({ num: 100, tier: "א" });
    expect(stored[1].cf).toEqual({ num: 101, ghost: 3 });
    // a switched-off field gives no number; the next one continues after the gap
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'num'", [org]));
    const off = await asService(async (q) => (await q<{ cf: Record<string, unknown> }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ד') returning custom_fields as cf", [org, status])).rows[0].cf);
    expect(off.num).toBeUndefined();
    await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'num'", [org]));
    const next = await asService(async (q) => (await q<{ cf: Record<string, unknown> }>("insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, 'ה', '{\"num\": 9}') returning custom_fields as cf", [org, status])).rows[0].cf);
    expect(next.num).toBe(102);
    // the numbers table is not in the API
    expect((await pgError(asUser(admin.id, (q) => q("select * from app.custom_field_numbers")))).code).toBe("42501");
  });

  it("formulas are worked out when read, never stored", async () => {
    await addField(admin.id, "deal", "total", "formula", { kind: "formula", expression: "{price} * if_empty({qty}, 1)", format: "currency", decimals: 2 });
    await addField(admin.id, "deal", "age", "formula", { kind: "formula", expression: "days({start}, {builtin:expected_close_date})", format: "number", decimals: 0 });
    await addField(admin.id, "deal", "vat", "formula", { kind: "formula", expression: "{builtin:amount} * 18 / 100", format: "number", decimals: 1 });
    const deal = await asUser(member.id, async (q) => (await q<{ id: string; cf: Record<string, unknown> }>(
      `insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, expected_close_date, custom_fields)
       values ($1, 'עסקה', $2, $3, 12345, '2026-12-31', '{"price": 1999, "qty": 3, "start": "2026-12-01"}') returning id, custom_fields as cf`,
      [org, pipeline.pipelineId, stage("open")])).rows[0]);
    expect(deal.cf).toEqual({ price: 1999, qty: 3, start: "2026-12-01" });
    expect((await values(member.id, "deal", [deal.id]))[deal.id]).toEqual({ total: 5997, age: 30, vat: 22.2 });
    // a person may not write a formula's key; a server write's is dropped
    expect((await pgError(asUser(member.id, (q) => q("update public.deals set custom_fields = '{\"$merge\": {\"total\": 1}}' where id = $1", [deal.id])))).hint).toBe("custom_field:computed");
    const after = await asAdmin(async (q) => (await q<{ cf: Record<string, unknown> }>("update public.deals set custom_fields = custom_fields || '{\"total\": 1, \"qty\": null}' where id = $1 returning custom_fields as cf", [deal.id])).rows[0].cf);
    expect(after.total).toBeUndefined();
    expect((await values(member.id, "deal", [deal.id]))[deal.id]).toEqual({ total: 1999, age: 30, vat: 22.2 });
    // a field the formula reads is retyped away: the formula gives nothing
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'start'", [org]));
    expect((await values(member.id, "deal", [deal.id]))[deal.id]).toEqual({ total: 1999, vat: 22.2 });
    await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'start'", [org]));
    // too many ids
    const many = Array.from({ length: 201 }, () => deal.id);
    expect((await pgError(values(member.id, "deal", many))).hint).toBe("computed_fields:too_many");
  });

  it("roll-ups count only what the reader may read; records the reader may not read get nothing", async () => {
    await addField(admin.id, "contact", "won", "rollup", { kind: "rollup", rollup: "deals_won_amount" });
    await addField(admin.id, "contact", "deals", "rollup", { kind: "rollup", rollup: "deals_count" });
    await addField(admin.id, "contact", "tasks", "rollup", { kind: "rollup", rollup: "open_tasks_count" });
    const contact = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוח', $2) returning id", [org, member.id])).rows[0].id);
    const hidden = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'אחר', $2) returning id", [org, owner.id])).rows[0].id);
    await asUser(owner.id, async (q) => {
      await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id, owner_id) values ($1, 'שלו', $2, $3, 10000, $4, $5)", [org, pipeline.pipelineId, stage("won"), contact, member.id]);
      await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id, owner_id) values ($1, 'של הבעלים', $2, $3, 90000, $4, $5)", [org, pipeline.pipelineId, stage("won"), contact, owner.id]);
      await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, contact_id, owner_id) values ($1, 'פתוחה', $2, $3, 5000, $4, $5)", [org, pipeline.pipelineId, stage("open"), contact, member.id]);
      await q("insert into public.tasks (organization_id, title, contact_id, owner_id) values ($1, 'לחזור', $2, $3)", [org, contact, member.id]);
    });
    expect((await values(owner.id, "contact", [contact]))[contact]).toEqual({ won: 100000, deals: 3, tasks: 1 });
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const seen = await values(member.id, "contact", [contact, hidden]);
      expect(seen[contact]).toEqual({ won: 10000, deals: 2, tasks: 1 });
      expect(seen[hidden]).toBeUndefined();
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
    // another business learns nothing
    expect(await asUser(other.id, async (q) => (await q<{ v: unknown }>("select public.computed_field_values($1, 'contact', $2::uuid[]) as v", [org, [contact]])).rows[0].v)).toEqual({});
    expect(otherOrg).toBeTruthy();
    // a company's contacts and a deal's contacts
    await addField(admin.id, "deal", "people", "rollup", { kind: "rollup", rollup: "contacts_count" });
    const deal = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'ד', $2, $3, $4) returning id", [org, pipeline.pipelineId, stage("open"), contact])).rows[0].id);
    await asUser(owner.id, (q) => q("insert into public.deal_contacts (organization_id, deal_id, contact_id) values ($1, $2, $3), ($1, $2, $4) on conflict do nothing", [org, deal, contact, hidden]));
    expect((await values(owner.id, "deal", [deal]))[deal].people).toBe(2);
  });

  it("a computed field is never a condition, score rule, validation rule or important field", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ computed_fields: true, validation_rules: true })]));
    expect((await pgError(asUser(admin.id, (q) =>
      q("update public.field_definitions set condition = $2 where organization_id = $1 and key = 'qty'", [org, JSON.stringify({ field: "total", op: "filled", effect: "show" })])))).hint).toBe("computed_field:not_allowed");
    expect((await pgError(asUser(admin.id, (q) =>
      q("insert into public.validation_rules (organization_id, object_type, conditions, message) values ($1, 'deal', $2, 'x')", [org, JSON.stringify([{ field: "total", op: "gt", value: 1 }])])))).hint).toMatch(/^(computed_field:not_allowed|validation_rules:invalid)$/);
    expect((await pgError(asUser(admin.id, (q) =>
      q("insert into public.lead_score_rules (organization_id, field, op, points) values ($1, 'cf:num', 'filled', 5)", [org])))).hint).toMatch(/^(computed_field:not_allowed|lead_score_rule:invalid)$/);
    expect((await pgError(asUser(admin.id, (q) =>
      q("update public.completeness_settings set fields = array['cf:total'] where organization_id = $1 and object_type = 'deal'", [org])))).hint).toBe("computed_field:not_allowed");
    // an automation's set_field and conversion never write one: app.custom_value_ok refuses every value
    expect(await asAdmin(async (q) => (await q<{ ok: boolean }>("select app.custom_value_ok('autonumber', '[]', '5') and app.custom_value_ok('formula', '[]', 'null') as ok")).rows[0].ok)).toBe(false);
  });

  it("review M1: integer settings written as 2.0 are refused, and a stored one never fails a read or an insert", async () => {
    for (const [fieldType, key, computed] of [
      ["formula", "m1a", { kind: "formula", expression: "1", format: "number", decimals: 2.0 }],
      ["autonumber", "m1b", { kind: "autonumber", prefix: "", start: 5.0 }],
    ] as const) {
      // pg sends JSON text; write the point explicitly
      const text = JSON.stringify(computed).replace(/"decimals":2/, '"decimals":2.0').replace(/"start":5/, '"start":5.0');
      const error = await pgError(asUser(admin.id, (q) => q(FIELD, [org, "lead", key, key, fieldType, text])));
      expect(error.hint, key).toBe("computed_field:invalid");
    }
    const error = await pgError(addField(admin.id, "lead", "m1c", "formula", { kind: "formula", expression: "round(1, 2.0)", format: "number", decimals: 0 }));
    expect([error.hint, (error as { detail?: string }).detail]).toEqual(["computed_field:formula", "round_digits"]);
    // bad values stored past the checks (as by an old build): reads and inserts still work
    // a server write (no session): owner (547) ב numbers existing records only for a person's new field, so no number is kept for them here
    await asAdmin((q) => q(FIELD, [org, "lead", "m1n", "m1n", "autonumber", JSON.stringify({ kind: "autonumber", prefix: "", start: 7 })]));
    await addField(admin.id, "lead", "m1f", "formula", { kind: "formula", expression: "round(10 / 3, 2)", format: "number", decimals: 1 });
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(`update public.field_definitions set computed = '{"kind": "autonumber", "prefix": "", "start": 7.0}'::jsonb where organization_id = $1 and key = 'm1n'`, [org]);
      await q(`update public.field_definitions set computed = '{"kind": "formula", "expression": "round(10 / 3, 2)", "format": "number", "decimals": 1.0}'::jsonb where organization_id = $1 and key = 'm1f'`, [org]);
    });
    const lead = await asUser(owner.id, async (q) => (await q<{ id: string; cf: Record<string, unknown> }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ו') returning id, custom_fields as cf", [org, status])).rows[0]);
    expect(lead.cf.m1n).toBe(1);
    expect((await values(owner.id, "lead", [lead.id]))[lead.id].m1f).toBe(3);
    // a roll-up stored without its kind, or with an unknown one, gives nothing and fails no call (delta review 1)
    await addField(admin.id, "lead", "m1r", "rollup", { kind: "rollup", rollup: "open_tasks_count" });
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(`update public.field_definitions set computed = '{"kind": "rollup"}'::jsonb where organization_id = $1 and key = 'm1r'`, [org]);
    });
    const read = (await values(owner.id, "lead", [lead.id]))[lead.id];
    expect(read.m1r).toBeUndefined();
    expect(read.m1f).toBe(3);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(`update public.field_definitions set computed = '{"kind": "rollup", "rollup": "nope"}'::jsonb where organization_id = $1 and key = 'm1r'`, [org]);
    });
    expect((await values(owner.id, "lead", [lead.id]))[lead.id].m1r).toBeUndefined();
    // a round(.., 2.0) tree stored by hand reads its digits as 0
    expect(await asAdmin(async (q) => (await q<{ v: unknown }>(`select app.formula_eval('{"t":"fn","f":"round","args":[{"t":"num","v":3.33},{"t":"num","v":2.0}]}'::jsonb, '{}', current_date) as v`)).rows[0].v)).toBe(3);
  });

  it("review M2: a record's huge or tiny stored number never fails a read", async () => {
    const deal = await asAdmin(async (q) => (await q<{ id: string }>(
      `insert into public.deals (organization_id, name, pipeline_id, stage_id, custom_fields)
       values ($1, 'ענקית', $2, $3, '{"qty": 1e70000, "price": 100}'::jsonb) returning id`, [org, pipeline.pipelineId, stage("open")])).rows[0].id);
    await addField(admin.id, "deal", "sq", "formula", { kind: "formula", expression: "{qty} * {qty}", format: "number", decimals: 0 });
    await addField(admin.id, "deal", "one", "formula", { kind: "formula", expression: "{qty}", format: "number", decimals: 0 });
    const got = (await values(owner.id, "deal", [deal]))[deal];
    expect(got.sq).toBeUndefined();
    expect(got.one).toBeUndefined();
    // if_empty takes over an input that is too big
    expect(got.total).toBe(100);
    await asAdmin((q) => q(`update public.deals set custom_fields = '{"qty": 1e-16000, "price": 100}'::jsonb where id = $1`, [deal]));
    const tiny = (await values(owner.id, "deal", [deal]))[deal];
    expect([tiny.sq, tiny.one]).toEqual([0, 0]);
  });

  it("review M3: 20 computed fields over 200 records within the bound", async () => {
    const BOUND_MS = 2000;
    const bigOwner = await createUser("cf-perf");
    const big = await createOrg(bigOwner.id, "עסק גדול");
    const bigPipeline = await defaultPipeline(big);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [big, JSON.stringify({ computed_fields: true })]);
      await q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'deal', 'a', 'א', 'number'), ($1, 'deal', 'b', 'ב', 'currency')", [big]);
    });
    // a formula of about 180 tokens and 20 field references (the limits)
    const long = Array.from({ length: 10 }, (_, i) => `round({a} * ${i + 1} / if_empty({b}, 1) - 1, 2)`).join(" + ");
    for (let i = 0; i < 10; i += 1) {
      await asUser(bigOwner.id, (q) => q(FIELD, [big, "deal", `f${i}`, `f${i}`, "formula", JSON.stringify({ kind: "formula", expression: long, format: "number", decimals: 2 })]));
      await asUser(bigOwner.id, (q) => q(FIELD, [big, "deal", `r${i}`, `r${i}`, "rollup", JSON.stringify({ kind: "rollup", rollup: i % 2 ? "open_tasks_count" : "contacts_count" })]));
    }
    const ids = await asAdmin(async (q) => (await q<{ id: string }>(
      `insert into public.deals (organization_id, name, pipeline_id, stage_id, custom_fields)
       select $1, 'עסקה ' || g, $2, $3, jsonb_build_object('a', g, 'b', g * 100) from generate_series(1, 200) g returning id`,
      [big, bigPipeline.pipelineId, bigPipeline.stages.find((s) => s.kind === "open")!.id])).rows.map((row) => row.id));
    // the median of three runs, so one slow moment on a shared CI runner does not fail it (about 800 ms here)
    const runs: number[] = [];
    let result: Record<string, Record<string, number>> = {};
    for (let run = 0; run < 3; run += 1) {
      const started = Date.now();
      result = await asUser(bigOwner.id, async (q) => (await q<{ v: Record<string, Record<string, number>> }>("select public.computed_field_values($1, 'deal', $2::uuid[]) as v", [big, ids])).rows[0].v);
      runs.push(Date.now() - started);
    }
    const took = [...runs].sort((a, b) => a - b)[1];
    console.info(`FLD-12 computed_field_values, 20 fields x 200 deals: ${runs.join(", ")} ms (median ${took})`);
    expect(Object.keys(result)).toHaveLength(200);
    expect(Object.keys(result[ids[0]])).toHaveLength(20);
    expect(took).toBeLessThan(BOUND_MS);
  });

  it("review low 7: a re-run of 021401 brings 021402 after it", () => {
    const { files } = rerunClosure([migrationFile("_computed_fields.sql")]);
    const first = files.findIndex((f) => f.endsWith("_computed_fields.sql"));
    const validate = files.findIndex((f) => f.endsWith("_computed_fields_validate.sql"));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(validate).toBeGreaterThan(first);
  });
});
