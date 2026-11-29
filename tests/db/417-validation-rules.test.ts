import { afterAll, beforeAll, describe, expect, it } from "vitest";

import fixture from "../unit/fixtures/validation-rules.json";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

const INSERT = "insert into public.validation_rules (organization_id, object_type, conditions, message) values ($1, $2, $3, $4) returning id";

/** FLD-11: validation rules (owner (527) ב: plan key `validation_rules` from Pro up). */
describe("validation rules (FLD-11)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let manager: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let org: string;
  let status: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const addRule = (userId: string, type: string, conditions: unknown, message: string) =>
    asUser(userId, async (q) => (await q<{ id: string }>(INSERT, [org, type, JSON.stringify(conditions), message])).rows[0].id);
  const removeAll = () => asAdmin((q) => q("update public.validation_rules set is_active = false where organization_id = $1", [org]));

  beforeAll(async () => {
    owner = await createUser("vr-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "vr-admin");
    manager = await addMember(org, owner.id, "manager", "vr-manager");
    member = await addMember(org, owner.id, "member", "vr-member");
    viewer = await addMember(org, owner.id, "viewer", "vr-viewer");
    status = await defaultLeadStatus(org);
    pipeline = await defaultPipeline(org);
    await asAdmin((q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options) values
           ($1, 'lead', 'tier', 'דרג', 'select', '["א", "ב"]'), ($1, 'lead', 'budget', 'תקציב', 'currency', '[]'),
           ($1, 'lead', 'vip', 'VIP', 'checkbox', '[]'), ($1, 'lead', 'note', 'הערה', 'text', '[]')`,
        [org],
      ),
    );
    await setFeatures({ validation_rules: true });
  });

  it("the plans hold the key of answer (527) ב, and the fallback is off", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'validation_rules')::boolean as on from public.plans")).rows);
    const byKey = new Map(rows.map((row) => [row.key, row.on]));
    expect([byKey.get("personal"), byKey.get("basic"), byKey.get("pro"), byKey.get("business")]).toEqual([false, false, true, true]);
    for (const row of rows) expect(row.on, row.key).not.toBeNull();
    expect(await asAdmin(async (q) => (await q<{ f: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'validation_rules')::boolean as f")).rows[0].f)).toBe(false);
  });

  it("the shared fixture: app.validation_conditions_hold = conditionsHold()", async () => {
    for (const item of fixture) {
      const holds = await asAdmin(async (q) => (await q<{ h: boolean }>("select app.validation_conditions_hold($1::jsonb, $2::jsonb) as h", [JSON.stringify(item.conditions), JSON.stringify(item.values)])).rows[0].h);
      expect(holds, item.name).toBe(item.holds);
    }
  });

  it("owners and admins write; managers, members and viewers read only", async () => {
    const id = await addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], "חסר טלפון");
    await addRule(owner.id, "lead", [{ field: "builtin:email", op: "empty" }], "חסר אימייל");
    for (const u of [manager, member, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.validation_rules where organization_id = $1", [org])), "read").toBeGreaterThan(0);
      expect((await pgError(addRule(u.id, "lead", [{ field: "builtin:phone", op: "empty" }], "x"))).code).toBe("42501");
      expect((await asUser(u.id, (q) => q("update public.validation_rules set message = 'x' where id = $1", [id]))).rowCount).toBe(0);
      expect((await asUser(u.id, (q) => q("delete from public.validation_rules where id = $1", [id]))).rowCount).toBe(0);
    }
    // the record type is fixed after insert
    expect((await pgError(asUser(owner.id, (q) => q("update public.validation_rules set object_type = 'deal' where id = $1", [id])))).code).toBe("42501");
    expect((await asUser(admin.id, (q) => q("delete from public.validation_rules where organization_id = $1", [org]))).rowCount).toBe(2);
  });

  it("checks the shape of the conditions", async () => {
    const bad = [
      [],
      [{ field: "builtin:phone", op: "equals", value: "x" }],
      [{ field: "builtin:nope", op: "empty" }],
      [{ field: "missing_key", op: "empty" }],
      [{ field: "tier", op: "gt", value: 3 }],
      [{ field: "tier", op: "in", value: [] }],
      [{ field: "vip", op: "empty" }],
      [{ field: "vip", op: "equals", value: "true" }],
      [{ field: "tier", op: "equals", value: true }],
      [{ field: "budget", op: "gt", value: "100" }],
      [{ field: "builtin:status", op: "filled", value: "x" }],
      [{ field: "builtin:status", op: "filled", extra: 1 }],
      Array.from({ length: 6 }, () => ({ field: "builtin:phone", op: "empty" })),
    ];
    for (const conditions of bad) {
      const error = await pgError(addRule(admin.id, "lead", conditions, "x"));
      expect(error.code, JSON.stringify(conditions)).toMatch(/^(P0001|23514)$/);
    }
    const ok = [
      [{ field: "tier", op: "in", value: ["א", "ב"] }],
      [{ field: "vip", op: "equals", value: false }],
      [{ field: "budget", op: "gt", value: 10000 }],
      [{ field: "builtin:status", op: "equals", value: status }],
    ];
    for (const conditions of ok) await addRule(admin.id, "lead", conditions, "תקין");
    // a deal's amount takes gt/lt; a lead built-in of another type does not exist on a deal
    await addRule(admin.id, "deal", [{ field: "builtin:amount", op: "lt", value: 100 }], "תקין");
    expect((await pgError(addRule(admin.id, "deal", [{ field: "builtin:status", op: "empty" }], "x"))).hint).toBe("validation_rules:invalid");
    expect((await pgError(addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], " רווח "))).code).toBe("23514");
    await asAdmin((q) => q("delete from public.validation_rules where organization_id = $1", [org]));
  });

  it("without the key: no new rule, no switch-on, no change; switching off and removing stay allowed; rules are not judged", async () => {
    const id = await addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], "חסר טלפון");
    await setFeatures({ validation_rules: false });
    try {
      expect((await pgError(addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], "x"))).hint).toBe("feature:validation_rules");
      expect((await pgError(asUser(admin.id, (q) => q("update public.validation_rules set message = 'אחר' where id = $1", [id])))).hint).toBe("feature:validation_rules");
      // not judged while the plan lacks the key
      await asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'בלי טלפון')", [org, status]));
      expect((await asUser(admin.id, (q) => q("update public.validation_rules set is_active = false where id = $1", [id]))).rowCount).toBe(1);
      expect((await pgError(asUser(admin.id, (q) => q("update public.validation_rules set is_active = true where id = $1", [id])))).hint).toBe("feature:validation_rules");
      expect((await asUser(admin.id, (q) => q("delete from public.validation_rules where id = $1", [id]))).rowCount).toBe(1);
    } finally {
      await setFeatures({ validation_rules: true });
    }
  });

  it("at most 100 rules per business", async () => {
    await asAdmin((q) =>
      q(
        `insert into public.validation_rules (organization_id, object_type, conditions, message, is_active)
           select $1, 'company', '[{"field": "builtin:phone", "op": "empty"}]'::jsonb, 'כלל ' || g, false from generate_series(1, 100) g`,
        [org],
      ),
    );
    try {
      expect((await pgError(addRule(admin.id, "company", [{ field: "builtin:phone", op: "empty" }], "אחד יותר"))).hint).toBe("validation_rules:max");
    } finally {
      await asAdmin((q) => q("delete from public.validation_rules where organization_id = $1", [org]));
    }
  });

  it("a person's save that makes a rule hold is refused with the business's message", async () => {
    const id = await addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }, { field: "tier", op: "equals", value: "א" }], "לליד בדרג א חייב להיות טלפון");
    try {
      const refused = await pgError(
        asUser(member.id, (q) => q(`insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, 'א בלי טלפון', '{"tier": "א"}')`, [org, status])),
      );
      expect(refused.code).toBe("P0001");
      expect(refused.hint).toBe("validation_rule:blocked");
      // OPS-05: the message names the rule by id; the business's text is in the detail
      expect(refused.message).toBe(`validation rule ${id} refused the save`);
      expect((refused as { detail?: string }).detail).toBe("לליד בדרג א חייב להיות טלפון");
      // one condition alone does not hold the rule
      const lead = await asUser(member.id, async (q) =>
        (await q<{ id: string }>(`insert into public.leads (organization_id, status_id, full_name, custom_fields) values ($1, $2, 'ב בלי טלפון', '{"tier": "ב"}') returning id`, [org, status])).rows[0].id,
      );
      // a $merge into the custom fields is judged as stored (the rule's trigger runs after the merge)
      expect((await pgError(asUser(member.id, (q) => q(`update public.leads set custom_fields = '{"$merge": {"tier": "א"}}' where id = $1`, [lead])))).message).toContain(id);
      // with a phone it passes
      await asUser(member.id, (q) => q(`update public.leads set custom_fields = '{"$merge": {"tier": "א"}}', phone = '050-1234567' where id = $1`, [lead]));
      // clearing the phone now makes the rule hold
      expect((await pgError(asUser(member.id, (q) => q("update public.leads set phone = null where id = $1", [lead])))).hint).toBe("validation_rule:blocked");
    } finally {
      await removeAll();
    }
  });

  it("a record that already breaks a rule keeps being edited, binned and restored", async () => {
    const lead = await asUser(member.id, async (q) => (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'ישן') returning id", [org, status])).rows[0].id);
    await addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], "חסר טלפון");
    try {
      await asUser(member.id, (q) => q("update public.leads set full_name = 'ישן מאוד' where id = $1", [lead]));
      await asUser(admin.id, (q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
      await asUser(admin.id, (q) => q("update public.leads set deleted_at = null where id = $1", [lead]));
    } finally {
      await removeAll();
    }
  });

  it("a deal: a won stage without an amount is refused; with an amount it passes", async () => {
    const won = pipeline.stages.find((s) => s.kind === "won")?.id as string;
    const open = pipeline.stages.find((s) => s.kind === "open")?.id as string;
    await addRule(admin.id, "deal", [{ field: "builtin:stage", op: "equals", value: won }, { field: "builtin:amount", op: "empty" }], "אי אפשר לסגור עסקה בלי סכום");
    try {
      const deal = await asUser(member.id, async (q) =>
        (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipeline.pipelineId, open, member.id])).rows[0].id,
      );
      expect((await pgError(asUser(member.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, won]))) as { detail?: string }).detail).toBe("אי אפשר לסגור עסקה בלי סכום");
      await asUser(member.id, (q) => q("update public.deals set stage_id = $2, amount_agorot = 50000 where id = $1", [deal, won]));
    } finally {
      await removeAll();
    }
  });

  it("server writes and switched-off rules or rules on a hidden field are not judged; an import's rows are (534) ב", async () => {
    await addRule(admin.id, "lead", [{ field: "builtin:phone", op: "empty" }], "חסר טלפון");
    try {
      // a server write (a definer path, or the superuser here)
      await asAdmin((q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'מהשרת')", [org, status]));
      // FLD-11 (534) ב: a row of the person's own running import is judged like any other write
      const job = await asUser(admin.id, async (q) =>
        (await q<{ id: string }>("insert into public.import_jobs (organization_id, entity_type, file_name, duplicate_mode) values ($1, 'lead', 'leads.csv', 'update') returning id", [org])).rows[0].id,
      );
      const refused = await pgError(
        asUser(admin.id, (q) => q("insert into public.leads (organization_id, status_id, full_name, import_job_id) values ($1, $2, 'מייבוא', $3)", [org, status, job])),
      );
      expect(refused.code).toBe("P0001");
      expect(refused.hint).toBe("validation_rule:blocked");
      expect((refused as { detail?: string }).detail).toBe("חסר טלפון");
      // a row that keeps the rule is written under the same job
      await asUser(admin.id, (q) => q("insert into public.leads (organization_id, status_id, full_name, phone, import_job_id) values ($1, $2, 'מייבוא עם טלפון', '0501234567', $3)", [org, status, job]));
      // an update-mode import's update (the x-crm-import header of the person's own running job) is judged too
      const lead = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.leads where organization_id = $1 and full_name = 'מייבוא עם טלפון'", [org])).rows[0].id);
      const update = await pgError(
        asUser(admin.id, async (q) => {
          await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-import": job })]);
          return q("update public.leads set phone = null where id = $1", [lead]);
        }),
      );
      expect(update.hint).toBe("validation_rule:blocked");
      // (535) א holds for an import too: a change that does not make the rule hold passes
      await asUser(admin.id, async (q) => {
        await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-import": job })]);
        return q("update public.leads set full_name = 'מייבוא שעודכן' where id = $1", [lead]);
      });
      expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and full_name = 'מייבוא'", [org]))).toBe(0);
    } finally {
      await removeAll();
    }
    // a switched-off rule
    await asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'כבוי')", [org, status]));
    // a rule on a hidden field
    await addRule(admin.id, "lead", [{ field: "note", op: "empty" }], "חסרה הערה");
    try {
      expect((await pgError(asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'בלי הערה')", [org, status])))).code).toBe("P0001");
      await asAdmin((q) => q("update public.field_definitions set is_active = false where organization_id = $1 and key = 'note'", [org]));
      await asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'שדה מוסתר')", [org, status]));
    } finally {
      await asAdmin((q) => q("update public.field_definitions set is_active = true where organization_id = $1 and key = 'note'", [org]));
      await removeAll();
    }
  });

  it("another business's rules never judge a save", async () => {
    const other = await createUser("vr-other");
    const otherOrg = await createOrg(other.id);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"validation_rules\": true}' where organization_id = $1", [otherOrg]));
    await asUser(other.id, (q) => q(INSERT, [otherOrg, "lead", JSON.stringify([{ field: "builtin:phone", op: "empty" }]), "של עסק אחר"]));
    await asUser(member.id, (q) => q("insert into public.leads (organization_id, status_id, full_name) values ($1, $2, 'שלנו')", [org, status]));
    // and the rules are not readable across businesses
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.validation_rules where organization_id = $1", [otherOrg]))).toBe(0);
    expect(await asUser(member.id, (q) => count(q, "select 1 from app.validation_rules_for_write($1, 'lead', false)", [otherOrg]))).toBe(0);
  });
});
