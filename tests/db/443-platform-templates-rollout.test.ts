import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Lookups } from "@/features/automations/queries";
import { resolveTemplateRule } from "@/features/automations/stored-templates";
import { TEMPLATES } from "@/features/automations/templates";

import { asAdmin, asAnon, asMfaUser, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

// ADM-06: industry templates, kits and automation templates kept in the database and versioned (the platform owner
// saves, every platform role reads, aal2, logged); validation by the rules of the tables the content lands in; a
// business keeps what an earlier version gave it; rollout flags that are stable per business and only grow.

const staffIds: string[] = [];
const T1 = "adm06_t1";
const T2 = "adm06_kit";
const A1 = "adm06_auto";
const FLAGS = ["adm06_flag", "adm06_flag_lists", "adm06_flag_off"];
const makeStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};

afterAll(async () => {
  await asAdmin(async (q) => {
    // the versions refuse a delete for everyone (trigger); the test's own rows go with the triggers set aside
    await q("set local session_replication_role = replica");
    await q("delete from app.industry_template_applications where key = any($1)", [[T1, T2]]);
    await q("delete from app.industry_template_versions where key = any($1)", [[T1, T2]]);
    await q("delete from app.industry_template_keys where key = any($1)", [[T1, T2]]);
    await q("delete from app.automation_template_versions where key = $1", [A1]);
    await q("delete from app.automation_template_keys where key = $1", [A1]);
    await q("delete from app.rollout_flags where key = any($1)", [FLAGS]);
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

type Json = Record<string, unknown>;

const services = () => asAdmin(async (q) => (await q<{ b: Json }>("select app.industry_template('services') as b")).rows[0].b);
const saveIndustry = (userId: string, key: string, kind: string, body: unknown, products: unknown, note: string | null = null) =>
  asMfaUser(userId, async (q) =>
    (await q<{ r: { version: number; changed: boolean } }>("select public.platform_save_industry_template($1, $2, $3::jsonb, $4::jsonb, $5) as r", [
      key,
      kind,
      JSON.stringify(body),
      products === null ? null : JSON.stringify(products),
      note,
    ])).rows[0].r,
  );
// a refused content answers {problem: <part>} and saves nothing; a bad key or kind raises
// ADM-06 (616) ב (migration 021438): a save is a draft; the platform owner publishes it
const publish = (kind: "industry" | "automation", key: string, version: number, userId = "") =>
  asMfaUser(userId, (q) => q(`select public.platform_publish_${kind}_template($1, $2)`, [key, version]));
let ownerId = "";
const problem = async (userId: string, key: string, kind: string, body: unknown, products: unknown) => {
  try {
    const r = (await saveIndustry(userId, key, kind, body, products)) as unknown as { problem?: string };
    return `problem:${r.problem}`;
  } catch (e) {
    const err = e as { code?: string; hint?: string };
    return `${err.code} ${err.hint}`;
  }
};

const RULE = {
  name: "בדיקה",
  trigger: "lead:status",
  trigger_to: { status_name: "לא ענה" },
  conditions: [],
  actions: [{ type: "notify", to: "owner", title: "x {{name}}" }],
};
const DB_RULE = {
  name: "בדיקה",
  entity_type: "lead",
  trigger_type: "field_changed",
  trigger_config: {},
  conditions: [],
  actions: [{ type: "notify", to: "owner", title: "x {{name}}" }],
};
const saveAuto = (userId: string, rule: unknown, dbRule: unknown, title = "תבנית בדיקה") =>
  asMfaUser(userId, async (q) =>
    (await q<{ r: { version: number; changed: boolean } }>(
      "select public.platform_save_automation_template($1, $2, 'תיאור', null, $3::jsonb, $4::jsonb, null) as r",
      [A1, title, JSON.stringify(rule), JSON.stringify(dbRule)],
    )).rows[0].r,
  );

describe("ADM-06: managed templates and rollout flags", () => {
  let owner: { id: string };
  let support: { id: string };
  let finance: { id: string };
  let readonly: { id: string };
  let alice: { id: string };
  let bob: { id: string };
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    owner = await createUser("adm06-owner");
    support = await createUser("adm06-support");
    finance = await createUser("adm06-finance");
    readonly = await createUser("adm06-readonly");
    await makeStaff(owner.id, "owner");
    ownerId = owner.id;
    await makeStaff(support.id, "support");
    await makeStaff(finance.id, "finance");
    await makeStaff(readonly.id, "readonly");
    alice = await createUser("adm06-alice");
    bob = await createUser("adm06-bob");
    orgA = await createOrg(alice.id, "עסק א");
    orgB = await createOrg(bob.id, "עסק ב");
  });

  it("version 1 of every template is the code's copy and passes the rules", async () => {
    const rows = await asAdmin(async (q) =>
      (await q<{ key: string; version: number; problem: string | null }>(
        "select v.key, v.version, app.industry_template_problem(v.key, k.kind, v.body, v.products) as problem from app.industry_template_versions v join app.industry_template_keys k using (key) where v.key not like 'adm06%'",
      )).rows,
    );
    expect(rows.length).toBe(14);
    for (const row of rows) {
      expect(row.version, row.key).toBe(1);
      expect(row.problem, row.key).toBeNull();
    }
    // the automation templates: the code's build() for a business, and the stored rule filled for the same business
    const lookups = {
      statuses: [{ id: "11111111-1111-4111-8111-111111111111", name: "לא ענה", kind: "open" }],
      pipelines: [{ id: "22222222-2222-4222-8222-222222222222", name: "מכירות", stages: [{ id: "33333333-3333-4333-8333-333333333333", name: "חדש", kind: "open" }] }],
    } as unknown as Lookups;
    const stored = await asUser(alice.id, async (q) =>
      (await q<{ t: Array<{ key: string; version: number; title: string; description: string; missing: string | null; rule: Json }> }>(
        "select public.automation_templates_current() as t",
      )).rows[0].t,
    );
    expect(stored.map((t) => t.key)).toEqual(TEMPLATES.map((t) => t.key));
    for (const code of TEMPLATES) {
      const row = stored.find((t) => t.key === code.key)!;
      expect(row.title).toBe(code.title);
      expect(row.description).toBe(code.description);
      expect(row.missing).toBe(code.missing ?? null);
      expect(resolveTemplateRule(row.rule, lookups), code.key).toEqual(code.build!(lookups));
    }
    // a business without the status: the code answers null, and so does the stored rule
    const none = { statuses: [], pipelines: [] } as unknown as Lookups;
    for (const code of TEMPLATES) {
      const row = stored.find((t) => t.key === code.key)!;
      expect(resolveTemplateRule(row.rule, none) === null, code.key).toBe(code.build!(none) === null);
    }
  });

  it("every platform role reads; only the platform owner with two-step verification saves; saves are logged", async () => {
    for (const who of [owner, support, finance, readonly]) {
      const lists = await asMfaUser(who.id, async (q) => (await q<{ l: { industry: unknown[] } }>("select public.platform_list_templates() as l")).rows[0].l);
      expect(lists.industry.length).toBeGreaterThanOrEqual(14);
    }
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_list_templates()")))).code).toBe("42501");
    expect((await pgError(asMfaUser(alice.id, (q) => q("select public.platform_list_templates()")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.platform_list_templates()")))).code).toBe("42501");

    const body = { ...(await services()), industry: T1, title: "תבנית בדיקה" };
    for (const who of [support, finance, readonly]) {
      expect((await pgError(saveIndustry(who.id, T1, "template", body, []))).code).toBe("42501");
    }
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_save_industry_template('adm06_t1', 'template', '{}'::jsonb, '[]'::jsonb, null)")))).code).toBe(
      "42501",
    );
    expect(await saveIndustry(owner.id, T1, "template", body, [], "גרסה ראשונה")).toEqual({ version: 1, changed: true });
    await publish("industry", T1, 1, owner.id);
    expect(
      await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'industry_template.save' and details->>'key' = $1 and actor_id = $2", [T1, owner.id])),
    ).toBe(1);
    // the app tables stay closed to people
    expect((await pgError(asUser(alice.id, (q) => q("select * from app.industry_template_versions")))).code).toBe("42501");
    expect((await pgError(asUser(alice.id, (q) => q("select * from app.industry_template_applications")))).code).toBe("42501");
    expect((await pgError(asUser(alice.id, (q) => q("select * from app.rollout_flags")))).code).toBe("42501");
  });

  it("refuses what the tables would refuse", async () => {
    const base = { ...(await services()), industry: T1, title: "תבנית בדיקה" } as unknown as Json & { pipeline: Json; fields: Json[]; automations: Json[] };
    const id = owner.id;
    expect(await problem(id, "Bad-Key", "template", base, [])).toBe("22023 platform_template:key");
    expect(await problem(id, "services", "kit", base, null)).toBe("22023 platform_template:kind");
    expect(await problem(id, T1, "template", { ...base, industry: "other" }, [])).toBe("problem:title");
    expect(await problem(id, T1, "template", { ...base, title: "" }, [])).toBe("problem:title");
    expect(await problem(id, T1, "template", { ...base, extra: 1 }, [])).toBe("problem:title");
    expect(
      await problem(id, T1, "template", { ...base, pipeline: { name: "x", stages: [{ name: "a", kind: "maybe", probability: 1, rot_days: null }] } }, []),
    ).toBe("problem:pipeline");
    expect(
      await problem(id, T1, "template", { ...base, pipeline: { name: "x", stages: [{ name: "a", kind: "won", probability: 100, rot_days: null }] } }, []),
    ).toBe("problem:pipeline");
    expect(await problem(id, T1, "template", { ...base, statuses: ["א".repeat(61)] }, [])).toBe("problem:statuses");
    expect(await problem(id, T1, "template", { ...base, statuses: ["Waiting", "waiting"] }, [])).toBe("problem:statuses");
    expect(await problem(id, T1, "template", { ...base, sources: ["גוגל", "גוגל"] }, [])).toBe("problem:sources");
    expect(
      await problem(id, T1, "template", { ...base, fields: [{ object_type: "lead", key: "x", label: "x", field_type: "select", options: ["א", "א"] }] }, []),
    ).toBe("problem:fields");
    expect(await problem(id, T1, "template", { ...base, automations: [{ ...(base.automations[0] as Json), entity_type: "company" }] }, [])).toBe(
      "problem:automations",
    );
    expect(
      await problem(id, T1, "template", { ...base, fields: [{ object_type: "lead", key: "x", label: "x", field_type: "user", options: [] }] }, []),
    ).toBe("problem:fields");
    expect(
      await problem(id, T1, "template", { ...base, fields: [{ object_type: "lead", key: "x", label: "x", field_type: "select", options: [] }] }, []),
    ).toBe("problem:fields");
    const auto = base.automations[0] as Json;
    expect(await problem(id, T1, "template", { ...base, automations: [{ ...auto, trigger_type: "birthday" }] }, [])).toBe("problem:automations");
    expect(await problem(id, T1, "template", { ...base, automations: [{ ...auto, actions: [] }] }, [])).toBe("problem:automations");
    expect(
      await problem(id, T1, "template", { ...base, automations: [{ ...auto, actions: [{ type: "delete_everything" }] }] }, []),
    ).toBe("problem:automations");
    expect(await problem(id, T1, "template", base, null)).toBe("problem:products");
    expect(await problem(id, T1, "template", base, [{ name: "x", kind: "punch_card", price_agorot: 1, billing: "one_time" }])).toBe(
      "problem:products",
    );

    // a kit: its message templates' merge fields, its form's field rule, its views
    const kit = await asAdmin(async (q) => (await q<{ b: Json & { template: Json; message_templates: Json[]; form: Json } }>("select app.industry_kit('clinic') as b")).rows[0].b);
    const k = { ...kit, template: { ...kit.template, industry: T2 } };
    expect(await problem(id, T2, "kit", k, [])).toBe("problem:body");
    expect(
      await problem(id, T2, "kit", { ...k, message_templates: [{ ...kit.message_templates[0], body: "שלום {שדה שלא קיים}" }] }, null),
    ).toBe("problem:message_templates");
    expect(
      await problem(id, T2, "kit", { ...k, message_templates: [{ ...kit.message_templates[0], message_type: "collection" }] }, null),
    ).toBe("problem:message_templates");
    expect(await problem(id, T2, "kit", { ...k, form: { ...kit.form, fields: [{ key: "password", required: true }] } }, null)).toBe(
      "problem:form",
    );
    expect(await problem(id, T2, "kit", { ...k, views: [{ object_type: "deal", name: "x", status: "y" }] }, null)).toBe("problem:views");
    // a valid kit under a new key saves
    expect(await saveIndustry(id, T2, "kit", k, null)).toEqual({ version: 1, changed: true });
    await publish("industry", T2, 1, id);

    // automation templates: the rule's shape and the converted rule by the engine's rules
    const auto2 = async (rule: unknown, db: unknown) => `problem:${((await saveAuto(id, rule, db)) as unknown as { problem?: string }).problem}`;
    expect(await auto2({ ...RULE, actions: [{ type: "create_deal", pipeline_id: { pipeline: "any" } }] }, DB_RULE)).toBe("problem:rule");
    expect(await auto2({ ...RULE, trigger_to: { status_id: "x" } }, DB_RULE)).toBe("problem:rule");
    expect(await auto2(RULE, { ...DB_RULE, actions: [] })).toBe("problem:converted");
    expect(await auto2({ ...RULE, extra_key: 1 }, DB_RULE)).toBe("problem:rule");
    expect(await auto2({ ...RULE, name: "בדיקה", conditions: Array.from({ length: 400 }, () => ({ key: "x".repeat(60), value: "y" })) }, DB_RULE)).toBe(
      "problem:rule",
    );
    expect(await auto2(RULE, { ...DB_RULE, name: "שם אחר" })).toBe("problem:converted");
    // item 17 (2): the answered placement rule of a business's own rule (021488): only on a lead rule, or a task rule with
    // on: "lead"; at the top, in an "or" group and in a flow step's conditions
    const answered = { kind: "answered", value: true };
    const notify = { type: "notify", to: "owner", title: "x {{name}}" };
    expect(await auto2(RULE, { ...DB_RULE, entity_type: "deal", conditions: [answered] })).toBe("problem:converted");
    expect(await auto2(RULE, { ...DB_RULE, entity_type: "contact", conditions: [{ any: [answered, { field: "email", op: "not_empty" }] }] })).toBe(
      "problem:converted",
    );
    expect(await auto2(RULE, { ...DB_RULE, entity_type: "task", conditions: [answered] })).toBe("problem:converted");
    expect(
      await auto2(RULE, { ...DB_RULE, entity_type: "deal", actions: [{ type: "branch_if", conditions: [answered] }, notify, { type: "branch_end" }] }),
    ).toBe("problem:converted");
    expect(
      await auto2(RULE, { ...DB_RULE, entity_type: "contact", actions: [{ type: "wait", amount: 1, unit: "hours", conditions: [answered] }, { type: "wait_end" }, notify] }),
    ).toBe("problem:converted");
    // where it can hold the rule passes (a lead rule; a task rule with on: "lead"; a lead rule's flow step)
    const judged = (db: unknown) =>
      asAdmin(async (q) =>
        (await q<{ p: string | null }>("select app.automation_template_problem('כותרת', 'תיאור', null, $1::jsonb, $2::jsonb) as p", [JSON.stringify(RULE), JSON.stringify(db)]))
          .rows[0].p,
      );
    expect(await judged(DB_RULE)).toBeNull();
    expect(await judged({ ...DB_RULE, conditions: [answered] })).toBeNull();
    expect(await judged({ ...DB_RULE, entity_type: "task", conditions: [{ ...answered, on: "lead" }] })).toBeNull();
    expect(await judged({ ...DB_RULE, actions: [{ type: "branch_if", conditions: [answered] }, notify, { type: "branch_end" }] })).toBeNull();
    expect(await judged({ ...DB_RULE, entity_type: "deal", conditions: [answered] })).toBe("converted");
    expect((await pgError(saveAuto(support.id, RULE, DB_RULE))).code).toBe("42501");
  });

  it("each save is a new version; a business keeps what an earlier version gave it", async () => {
    const v1 = (await asAdmin(async (q) => (await q<{ b: Json }>("select body as b from app.industry_template_versions where key = $1 and version = 1", [T1])).rows[0].b)) as Json & {
      statuses: string[];
    };
    const statusCount = (org: string, name: string) => asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1 and name = $2", [org, name]));
    const apply = (userId: string, org: string) => asUser(userId, (q) => q("select public.apply_industry_template($1, $2)", [org, T1]));

    await apply(alice.id, orgA);
    expect(await statusCount(orgA, "סטטוס גרסה 2")).toBe(0);
    const stagesBefore = await asAdmin((q) => count(q, "select 1 from public.stages where organization_id = $1", [orgA]));

    // version 2 renames a stage and adds a status: A keeps its stages, gets only the new status when it applies again
    const pipeline = v1.pipeline as { name: string; stages: Array<Json & { name: string }> };
    const v2 = {
      ...v1,
      statuses: [...v1.statuses, "סטטוס גרסה 2"],
      pipeline: { ...pipeline, stages: pipeline.stages.map((s, i) => (i === 0 ? { ...s, name: "שלב חדש בגרסה 2" } : s)) },
    };
    expect(await saveIndustry(owner.id, T1, "template", v2, [])).toEqual({ version: 2, changed: true });
    // the same content again saves nothing
    expect(await saveIndustry(owner.id, T1, "template", v2, [])).toEqual({ version: 2, changed: false });
    await publish("industry", T1, 2, ownerId);
    expect(await asAdmin(async (q) => (await q<{ b: Json }>("select app.industry_template($1) as b", [T1])).rows[0].b)).toEqual(v2);

    await apply(alice.id, orgA);
    expect(await statusCount(orgA, "סטטוס גרסה 2")).toBe(1);
    // the renamed stage is a new open stage; nothing A had was renamed or removed
    expect(await asAdmin((q) => count(q, "select 1 from public.stages where organization_id = $1", [orgA]))).toBe(stagesBefore + 1);
    expect(await asAdmin((q) => count(q, "select 1 from public.stages where organization_id = $1 and name = $2", [orgA, pipeline.stages[0].name]))).toBe(1);

    await apply(bob.id, orgB);
    expect(await statusCount(orgB, "סטטוס גרסה 2")).toBe(1);
    const applied = await asAdmin(async (q) =>
      (await q<{ organization_id: string; version: number; complete: boolean; applied_by: string }>(
        "select organization_id, version, complete, applied_by from app.industry_template_applications where key = $1 order by id",
        [T1],
      )).rows,
    );
    expect(applied.map((a) => [a.organization_id, a.version])).toEqual([
      [orgA, 1],
      [orgA, 2],
      [orgB, 2],
    ]);
    expect(applied[2].applied_by).toBe(bob.id);

    // a saved version never changes and is never removed; an earlier one comes back as a new version
    expect((await pgError(asAdmin((q) => q("update app.industry_template_versions set note = 'x' where key = $1", [T1])))).code).toBe("22023");
    expect((await pgError(asAdmin((q) => q("update app.industry_template_versions set created_by = null, note = 'x' where key = $1", [T1])))).code).toBe(
      "22023",
    );
    expect((await pgError(asAdmin((q) => q("delete from app.industry_template_versions where key = $1", [T1])))).code).toBe("22023");
    expect((await pgError(asAdmin((q) => q("delete from app.automation_template_versions where key = 'birthday'")))).code).toBe("22023");
    expect((await pgError(asAdmin((q) => q("truncate app.industry_template_versions cascade")))).code).toBe("22023");
    expect((await pgError(asAdmin((q) => q("truncate app.automation_template_versions cascade")))).code).toBe("22023");
    const restored = await asMfaUser(owner.id, async (q) => (await q<{ r: Json }>("select public.platform_restore_industry_template($1, 1) as r", [T1])).rows[0].r);
    expect(restored).toEqual({ version: 3, changed: true });
    await publish("industry", T1, 3, ownerId);
    const current = await asUser(alice.id, async (q) =>
      (await q<{ t: Array<{ key: string; version: number; body: Json }> }>("select public.industry_templates_current() as t")).rows[0].t,
    );
    expect(current.find((t) => t.key === T1)).toMatchObject({ version: 3, body: v1 });
    // the detail screen counts businesses per version
    const detail = await asMfaUser(readonly.id, async (q) =>
      (await q<{ d: { applied: Array<{ version: number; businesses: number }> } }>("select public.platform_industry_template($1) as d", [T1])).rows[0].d,
    );
    expect(detail.applied).toEqual([
      { version: 2, businesses: 2 },
      { version: 1, businesses: 1 },
    ]);

    // automation templates: versions, and the same content saves nothing
    expect(await saveAuto(owner.id, RULE, DB_RULE)).toEqual({ version: 1, changed: true });
    expect(await saveAuto(owner.id, RULE, DB_RULE)).toEqual({ version: 1, changed: false });
    expect(await saveAuto(owner.id, RULE, DB_RULE, "כותרת חדשה")).toEqual({ version: 2, changed: true });
    await publish("automation", A1, 2, ownerId);
    const autos = await asUser(bob.id, async (q) => (await q<{ t: Array<{ key: string; title: string }> }>("select public.automation_templates_current() as t")).rows[0].t);
    expect(autos.find((t) => t.key === A1)?.title).toBe("כותרת חדשה");
    expect((await pgError(asAnon((q) => q("select public.automation_templates_current()")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.industry_templates_current()")))).code).toBe("42501");
  });

  it("a kit's message templates carry its version; deleting a saver's account keeps their versions", async () => {
    // T2 (a kit, version 1) applied: its message templates are marked kit-v1
    await asUser(alice.id, (q) => q("select public.apply_industry_template($1, $2)", [orgA, T2]));
    const marks = await asAdmin(async (q) =>
      (await q<{ w: string | null }>("select distinct wording_version as w from public.message_templates where organization_id = $1 and wording_version like 'kit-%'", [orgA])).rows,
    );
    expect(marks.map((m) => m.w)).toEqual(["kit-v1"]);

    // a platform owner whose account is deleted: their versions stay, saver cleared (the one update the freeze lets by)
    const leaver = await createUser("adm06-leaver");
    await makeStaff(leaver.id, "owner");
    const body = (await asAdmin(async (q) => (await q<{ b: Json }>("select body as b from app.industry_template_versions where key = $1 and version = 1", [T1])).rows[0].b)) as Json & {
      sources: string[];
    };
    const saved = await saveIndustry(leaver.id, T1, "template", { ...body, sources: [...body.sources, "מקור של מי שעזב"] }, []);
    await publish("industry", T1, saved.version, leaver.id);
    const autoSaved = await saveAuto(leaver.id, RULE, DB_RULE, "כותרת של מי שעזב");
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = $1", [leaver.id]);
      await q("delete from auth.users where id = $1", [leaver.id]);
    });
    const rows = await asAdmin(async (q) =>
      (await q<{ created_by: string | null; title: string | null }>(
        "select created_by, null as title from app.industry_template_versions where key = $1 and version = $2 union all select created_by, title from app.automation_template_versions where key = $3 and version = $4",
        [T1, saved.version, A1, autoSaved.version],
      )).rows,
    );
    expect(rows).toEqual([
      { created_by: null, title: null },
      { created_by: null, title: "כותרת של מי שעזב" },
    ]);
  });

  it("rollout flags: the platform owner sets them, logged; a business stays in as the percent grows", async () => {
    const set = (userId: string, key: string, percent: number, enabled: boolean, allow: string[] = [], deny: string[] = []) =>
      asMfaUser(userId, (q) => q("select public.platform_set_rollout_flag($1, 'בדיקה', $2, $3, $4::uuid[], $5::uuid[])", [key, percent, enabled, allow, deny]));
    for (const who of [support, finance, readonly]) {
      expect((await pgError(set(who.id, FLAGS[0], 10, true))).code).toBe("42501");
    }
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_set_rollout_flag('adm06_flag', 'x', 10, true, '{}', '{}')")))).code).toBe("42501");
    expect((await pgError(set(owner.id, "Bad", 10, true))).hint).toBe("rollout:key");
    expect((await pgError(set(owner.id, FLAGS[0], 101, true))).hint).toBe("rollout:percent");
    expect((await pgError(set(owner.id, FLAGS[0], 10, true, [orgA], [orgA]))).hint).toBe("rollout:both_lists");
    expect((await pgError(set(owner.id, FLAGS[0], 10, true, [crypto.randomUUID()]))).hint).toBe("rollout:unknown_org");

    const ids = Array.from({ length: 300 }, () => crypto.randomUUID());
    const onSet = async () =>
      new Set(
        await asAdmin(async (q) =>
          (await q<{ id: string }>("select o as id from unnest($1::uuid[]) o where app.rollout_on(o, $2)", [ids, FLAGS[0]])).rows.map((r) => r.id),
        ),
      );
    // unknown flag = off
    expect((await onSet()).size).toBe(0);
    await set(owner.id, FLAGS[0], 10, true);
    const at10 = await onSet();
    expect(await onSet()).toEqual(at10);
    expect(at10.size).toBeGreaterThan(5);
    expect(at10.size).toBeLessThan(70);
    await set(owner.id, FLAGS[0], 50, true);
    const at50 = await onSet();
    expect([...at10].every((id) => at50.has(id))).toBe(true);
    expect(at50.size).toBeGreaterThan(at10.size);
    await set(owner.id, FLAGS[0], 100, true);
    expect((await onSet()).size).toBe(300);
    await set(owner.id, FLAGS[0], 0, true);
    expect((await onSet()).size).toBe(0);
    await set(owner.id, FLAGS[0], 100, false);
    expect((await onSet()).size).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'rollout.set' and details->>'key' = $1", [FLAGS[0]]))).toBe(5);

    // allow and deny lists; a member reads only their own business's flags
    await set(owner.id, FLAGS[1], 0, true, [orgA], [orgB]);
    await set(owner.id, FLAGS[2], 100, false, [orgA]);
    const flagsFor = (userId: string, org: string) =>
      asUser(userId, async (q) => (await q<{ f: string[] }>("select public.rollout_flags_for($1) as f", [org])).rows[0].f);
    expect(await flagsFor(alice.id, orgA)).toContain(FLAGS[1]);
    expect(await flagsFor(alice.id, orgA)).not.toContain(FLAGS[2]);
    await set(owner.id, FLAGS[1], 100, true, [orgA], [orgB]);
    expect(await flagsFor(bob.id, orgB)).not.toContain(FLAGS[1]);
    // not a member: nothing, whatever is on there
    expect(await flagsFor(bob.id, orgA)).toEqual([]);
    expect((await pgError(asAnon((q) => q("select public.rollout_flags_for($1)", [orgA])))).code).toBe("42501");

    const list = await asMfaUser(readonly.id, async (q) =>
      (await q<{ l: { flags: Array<{ key: string; allow: Array<{ id: string }>; on_count: number }> } }>("select public.platform_list_rollout_flags() as l")).rows[0].l,
    );
    const lists = list.flags.find((f) => f.key === FLAGS[1])!;
    expect(lists.allow.map((o) => o.id)).toEqual([orgA]);
    expect(lists.on_count).toBeGreaterThanOrEqual(1);
  });
});
