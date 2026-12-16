import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CF_CONDITION_KINDS, CF_CONDITION_OPS, CF_ALL_OPS } from "@/features/automations/cf-conditions";
import { FIELD_TYPES } from "@/features/custom-fields/types";

import { asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * AUT-15 (owner's answer 721): automation conditions on custom fields ({field: "cf:<key>", op, value?, on?}) in a rule's
 * conditions, an "or" group, a branch and an until-wait. The closed list of operators is one list mirrored SQL/TS; the
 * engine reads the field's definition of the record's own business at call time (inactive, deleted or another type =
 * the leaf does not hold); a person's write refuses a new or changed leaf that does not fit, and a stored rule stays
 * saveable.
 */
describe("automation conditions on custom fields (AUT-15)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const notify = { type: "notify", to: "owner", title: "x" };
  const rule = (conditions: unknown[], actions: unknown[] = [notify], entity = "lead", orgId = () => org, user = () => owner) =>
    asUser(user().id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, $3, 'created', '{}', $4, $5) returning id",
          [orgId(), `שדה ${++n}`, entity, JSON.stringify(conditions), JSON.stringify(actions)],
        )
      ).id,
    );
  const off = (id: string) => asAdmin((q) => q("update public.automations set is_active = false where id = $1", [id]));
  const field = (object: string, key: string, type: string, options: string[] = [], orgId = org) =>
    asAdmin((q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values ($1, $2, $3, $4, $5, $6)", [
        orgId,
        object,
        key,
        key,
        type,
        JSON.stringify(options),
      ]),
    );
  const setCf = (table: string, id: string, values: Record<string, unknown>) =>
    asAdmin((q) => q(`update public.${table} set custom_fields = custom_fields || $2::jsonb where id = $1`, [id, JSON.stringify(values)]));
  const matches = (type: string, id: string, conditions: unknown[]) =>
    asAdmin(
      async (q) =>
        (await one<{ r: boolean }>(q, "select app.automation_conditions_match(app.automation_record($1, $2, $3), $4::jsonb) as r", [type, org, id, JSON.stringify(conditions)])).r,
    );
  const drain = async () => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]));
      if (left === 0) return;
    }
    throw new Error("events were not processed");
  };
  const note = (lead: string) =>
    asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'out' as v from public.leads where id = $1", [lead])).v);
  const setOut = (value: string) => ({ type: "set_field", field: "cf:out", value });

  beforeAll(async () => {
    owner = await createUser("cfc-owner");
    outsider = await createUser("cfc-outsider");
    org = await createOrg(owner.id, "עסק השדות");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await field("lead", "kind", "select", ["VIP", "רגיל"]);
    await field("lead", "size", "number");
    await field("lead", "price", "currency");
    await field("lead", "due", "date");
    await field("lead", "ok", "checkbox");
    await field("lead", "tags2", "multi_select", ["א", "ב"]);
    await field("lead", "note", "text");
    await field("lead", "at", "datetime");
    await field("lead", "who", "user");
    await field("lead", "out", "text");
    await field("contact", "tier", "select", ["זהב", "כסף"]);
    await field("company", "segment", "select", ["SMB", "ENT"]);
    // a field of the same key in another business, of another type
    await field("lead", "kind", "number", [], otherOrg);
    await field("lead", "secret", "select", ["x"], otherOrg);
  });

  it("the closed list is one list: app.automation_cf_kind / _ops equal CF_CONDITION_KINDS / CF_CONDITION_OPS", async () => {
    for (const type of FIELD_TYPES) {
      const kind = await asAdmin(async (q) => (await one<{ k: string | null }>(q, "select app.automation_cf_kind($1) as k", [type])).k);
      expect(kind, type).toBe(CF_CONDITION_KINDS[type] ?? null);
    }
    for (const [kind, ops] of Object.entries(CF_CONDITION_OPS)) {
      const sql = await asAdmin(async (q) => (await one<{ o: string[] }>(q, "select app.automation_cf_ops($1) as o", [kind])).o);
      expect(sql, kind).toEqual([...ops]);
    }
    // the shape check takes exactly the union
    for (const op of CF_ALL_OPS) {
      const ok = await asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.automation_condition_item_ok($1::jsonb, true) as r", [JSON.stringify({ field: "cf:kind", op })])).r);
      expect(ok, op).toBe(true);
    }
    const union = [...new Set(Object.values(CF_CONDITION_OPS).flat())].sort();
    expect([...CF_ALL_OPS].sort()).toEqual(union);
  });

  it("the engine reads each type by its own operators, with the definition of the record's own business", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד עם שדות" });
    await setCf("leads", lead, { kind: "VIP", size: 12, price: 150000, due: "2026-12-16", ok: true, tags2: ["א"], note: "Big VIP", at: "2026-12-16T10:00" });
    expect(await matches("lead", lead, [{ field: "cf:kind", op: "eq", value: "VIP" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:kind", op: "neq", value: "VIP" }])).toBe(false);
    expect(await matches("lead", lead, [{ field: "cf:size", op: "gt", value: "10" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:size", op: "lte", value: "11" }])).toBe(false);
    expect(await matches("lead", lead, [{ field: "cf:price", op: "gte", value: "150000" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:due", op: "lt", value: "2027-01-01" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:due", op: "eq", value: "2026-12-16" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:ok", op: "is_true" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:tags2", op: "contains", value: "א" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:tags2", op: "not_contains", value: "א" }])).toBe(false);
    expect(await matches("lead", lead, [{ field: "cf:note", op: "contains", value: "vip" }])).toBe(true);
    expect(await matches("lead", lead, [{ field: "cf:at", op: "not_empty" }])).toBe(true);
    // a type outside the list (user) never holds
    expect(await matches("lead", lead, [{ field: "cf:who", op: "empty" }])).toBe(false);
    // an "or" group and a built-in leaf beside it
    expect(await matches("lead", lead, [{ any: [{ field: "cf:kind", op: "eq", value: "רגיל" }, { field: "cf:size", op: "gt", value: "5" }] }, { field: "full_name", op: "not_empty" }])).toBe(true);
    // a key of another business only: no definition here, so it does not hold (its rows are never read)
    expect(await matches("lead", lead, [{ field: "cf:secret", op: "empty" }])).toBe(false);
    // a contact's field read through "on" (a deal's contact)
    const contact = await own(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש') returning id", [org])).id);
    await setCf("contacts", contact, { tier: "זהב" });
    const { pipelineId: pipeline, stages } = await defaultPipeline(org);
    const stage = stages.find((s) => s.kind === "open")!.id;
    const deal = await own(async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipeline, stage, contact])).id,
    );
    expect(await matches("deal", deal, [{ field: "cf:tier", op: "eq", value: "זהב", on: "contact" }])).toBe(true);
    // the deal itself has no field "tier"
    expect(await matches("deal", deal, [{ field: "cf:tier", op: "empty" }])).toBe(false);
    // a contact rule reads the contact's own field
    expect(await matches("contact", contact, [{ field: "cf:tier", op: "eq", value: "זהב" }])).toBe(true);
  });

  it("fails closed: an inactive or deleted field, a changed type, a value of the wrong shape", async () => {
    await field("lead", "gone", "select", ["a"]);
    await field("lead", "hidden", "select", ["a"]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד לסגירה" });
    await setCf("leads", lead, { gone: "a", hidden: "a", size: "12" });
    expect(await matches("lead", lead, [{ field: "cf:hidden", op: "eq", value: "a" }])).toBe(true);
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'hidden'", [org]));
    expect(await matches("lead", lead, [{ field: "cf:hidden", op: "eq", value: "a" }])).toBe(false);
    expect(await matches("lead", lead, [{ field: "cf:hidden", op: "not_empty" }])).toBe(false);
    await asAdmin((q) => q("delete from public.field_definitions where organization_id = $1 and key = 'gone'", [org]));
    expect(await matches("lead", lead, [{ field: "cf:gone", op: "eq", value: "a" }])).toBe(false);
    // a number stored as text
    expect(await matches("lead", lead, [{ field: "cf:size", op: "gt", value: "5" }])).toBe(false);
    // an operator the type does not take
    expect(await matches("lead", lead, [{ field: "cf:kind", op: "gt", value: "5" }])).toBe(false);
    // a stored type the engine does not know (a changed type, written as old data)
    await asAdmin((q) => q("update public.field_definitions set field_type = 'number' where organization_id = $1 and key = 'kind'", [org]));
    await setCf("leads", lead, { kind: "VIP" });
    expect(await matches("lead", lead, [{ field: "cf:kind", op: "eq", value: "VIP" }])).toBe(false);
    await asAdmin((q) => q("update public.field_definitions set field_type = 'select' where organization_id = $1 and key = 'kind'", [org]));
    // never raises over a cf leaf
    await expect(matches("lead", lead, [{ field: "cf:kind", op: "eq", value: 5 }])).resolves.toBe(false);
  });

  it("a person's save is refused for a leaf that does not fit, in conditions, groups, branches and until-waits", async () => {
    const bad: Array<[unknown, string]> = [
      [{ field: "cf:nope", op: "empty" }, "lead"],
      [{ field: "cf:kind", op: "eq", value: "אחר" }, "lead"],
      [{ field: "cf:kind", op: "gt", value: "1" }, "lead"],
      [{ field: "cf:kind", op: "eq" }, "lead"],
      [{ field: "cf:size", op: "gt", value: "abc" }, "lead"],
      [{ field: "cf:due", op: "lt", value: "2026-02-30" }, "lead"],
      [{ field: "cf:ok", op: "is_true", value: "1" }, "lead"],
      [{ field: "cf:note", op: "contains", value: "" }, "lead"],
      [{ field: "cf:who", op: "empty" }, "lead"],
      [{ field: "cf:secret", op: "empty" }, "lead"],
      [{ field: "cf:hidden", op: "empty" }, "lead"],
      [{ field: "cf:tier", op: "empty" }, "lead"],
      [{ field: "cf:kind", op: "empty" }, "task"],
      [{ field: "cf:segment", op: "empty", on: "company" }, "lead"],
      [{ field: "cf:segment", op: "empty", on: "contact" }, "deal"],
      [{ field: "cf:Kind", op: "empty" }, "lead"],
      [{ field: "cf:kind", op: "like", value: "VIP" }, "lead"],
    ];
    for (const [item, entity] of bad) {
      const first = await rule([item], [notify], entity).then(
        (id) => ({ hint: `saved ${id} ${JSON.stringify(item)} ${entity}` }),
        (e: { hint?: string }) => e,
      );
      expect(first.hint, JSON.stringify(item)).toBe("automation:conditions");
      expect((await pgError(rule([{ any: [item, { field: "cf:kind", op: "empty" }] }], [notify], entity))).hint).toBe("automation:conditions");
      expect((await pgError(rule([], [{ type: "branch_if", conditions: [item] }, notify, { type: "branch_end" }], entity))).hint).toMatch(/^automation:/);
      expect(
        (await pgError(rule([], [{ type: "wait", amount: 1, unit: "hours", conditions: [item] }, { type: "wait_end" }, notify], entity))).hint,
      ).toMatch(/^automation:/);
    }
    // what fits is saved
    for (const [item, entity] of [
      [{ field: "cf:kind", op: "eq", value: "VIP" }, "lead"],
      [{ field: "cf:size", op: "lte", value: "-2.5" }, "lead"],
      [{ field: "cf:due", op: "gt", value: "2026-02-28" }, "lead"],
      [{ field: "cf:ok", op: "is_false" }, "lead"],
      [{ field: "cf:tags2", op: "contains", value: "ב" }, "lead"],
      [{ field: "cf:tier", op: "eq", value: "כסף", on: "contact" }, "deal"],
      [{ field: "cf:segment", op: "eq", value: "SMB", on: "company" }, "contact"],
      [{ field: "cf:kind", op: "empty", on: "lead" }, "task"],
    ] as Array<[unknown, string]>) {
      await off(await rule([item], [notify], entity));
    }
    // an outsider cannot probe another business's keys: RLS or the check refuses either way
    expect((await pgError(rule([{ field: "cf:kind", op: "eq", value: "VIP" }], [notify], "lead", () => org, () => outsider))).code).toMatch(/42501|22023/);
  });

  it("a stored rule stays saveable after its field is hidden; a changed leaf is judged again", async () => {
    await field("lead", "later", "select", ["a", "b"]);
    const leaf = { field: "cf:later", op: "eq", value: "a" };
    const branch = { type: "branch_if", conditions: [leaf] };
    const id = await rule([leaf], [branch, notify, { type: "branch_end" }]);
    await off(id);
    await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'later'", [org]));
    // other edits pass: the name, the steps around the stored branch, the conditions with the same leaf plus another
    await own((q) => q("update public.automations set name = 'שם חדש' where id = $1", [id]));
    await own((q) => q("update public.automations set actions = $2 where id = $1", [id, JSON.stringify([branch, { ...notify, title: "y" }, { type: "branch_end" }])]));
    await own((q) => q("update public.automations set conditions = $2 where id = $1", [id, JSON.stringify([leaf, { field: "cf:kind", op: "not_empty" }])]));
    // the stored leaf moved into a group is still a leaf the rule held
    await own((q) => q("update public.automations set conditions = $2 where id = $1", [id, JSON.stringify([{ any: [leaf, { field: "cf:kind", op: "empty" }] }])]));
    // a changed leaf on the hidden field is refused
    const err = await pgError(own((q) => q("update public.automations set conditions = $2 where id = $1", [id, JSON.stringify([{ ...leaf, value: "b" }])])));
    expect(err.hint).toBe("automation:conditions");
    // a leaf that only drops a key of a stored one is a new leaf (no partial matching)
    const err2 = await pgError(own((q) => q("update public.automations set conditions = $2 where id = $1", [id, JSON.stringify([{ field: "cf:later", op: "eq" }])])));
    expect(err2.hint).toBe("automation:conditions");
    // the engine answers false for it now
    const lead = await insertLead(owner.id, org, { full_name: "ליד מוסתר" });
    await setCf("leads", lead, { later: "a" });
    expect(await matches("lead", lead, [leaf])).toBe(false);
  });

  it("runs: the rule's own condition, a branch, and an until-wait judged again", async () => {
    const auto = await rule(
      [{ field: "cf:kind", op: "eq", value: "VIP" }],
      [
        { type: "branch_if", conditions: [{ field: "cf:size", op: "gte", value: "10" }] },
        setOut("גדול"),
        { type: "branch_else" },
        setOut("קטן"),
        { type: "branch_end" },
      ],
    );
    const big = await insertLead(owner.id, org, { full_name: "ליד גדול", custom_fields: { kind: "VIP", size: 20 } });
    const small = await insertLead(owner.id, org, { full_name: "ליד קטן", custom_fields: { kind: "VIP", size: 2 } });
    const plain = await insertLead(owner.id, org, { full_name: "ליד רגיל", custom_fields: { kind: "רגיל", size: 20 } });
    await drain();
    expect(await note(big)).toBe("גדול");
    expect(await note(small)).toBe("קטן");
    expect(await note(plain)).toBeNull();
    await off(auto);

    const waiter = await rule([], [
      { type: "wait", amount: 1, unit: "hours", conditions: [{ field: "cf:ok", op: "is_true" }] },
      { type: "wait_else" },
      setOut("לא סומן"),
      { type: "wait_end" },
      setOut("סומן"),
    ]);
    const yes = await insertLead(owner.id, org, { full_name: "ליד שיסומן" });
    const no = await insertLead(owner.id, org, { full_name: "ליד שלא יסומן" });
    await drain();
    expect(await note(yes)).toBeNull();
    await setCf("leads", yes, { ok: true });
    await asAdmin((q) => q("update app.automation_waits set next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [waiter]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await note(yes)).toBe("סומן");
    expect(await note(no)).toBeNull();
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = now() - interval '1 second', next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [waiter]),
    );
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await note(no)).toBe("לא סומן");
    await off(waiter);
  });

  it("app.automation_conditions_untimed keeps cf leaves", async () => {
    const list = [{ field: "cf:kind", op: "eq", value: "VIP" }, { kind: "hours", value: "in" }, { any: [{ field: "cf:size", op: "empty" }, { field: "name", op: "empty" }] }];
    const kept = await asAdmin(async (q) => (await one<{ r: unknown }>(q, "select app.automation_conditions_untimed($1::jsonb) as r", [JSON.stringify(list)])).r);
    expect(kept).toEqual([list[0], list[2]]);
  });
});
