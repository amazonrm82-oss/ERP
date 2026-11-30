import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/** AUT-11 (owner's answers (579) א, (580) א): every save of a rule is a version, the last 20 are kept, "go back". */
describe("automation versions (AUT-11)", () => {
  let owner: U, member: U, outsider: U;
  let org: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const versions = (auto: string) =>
    asAdmin(async (q) =>
      (
        await q<{ version_no: number; name: string; actions: unknown; is_active: boolean; saved_by: string | null; restored_from: number | null }>(
          "select version_no, name, actions, is_active, saved_by, restored_from from app.automation_versions where automation_id = $1 order by version_no",
          [auto],
        )
      ).rows,
    );
  const note = (body: string) => JSON.stringify([{ type: "create_note", body }]);
  const newRule = (name = "כלל גרסאות") =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, $2, 'lead', 'created', $3) returning id",
          [org, name, note("ראשונה")],
        )
      ).id,
    );

  beforeAll(async () => {
    owner = await createUser("ver-owner");
    org = await createOrg(owner.id, "עסק הגרסאות");
    member = await addMember(org, owner.id, "member", "ver-member");
    outsider = await createUser("ver-outsider");
    await createOrg(outsider.id, "עסק אחר");
  });

  it("every rule has a version: a save of its content adds one, switching it on or off does not", async () => {
    const auto = await newRule();
    expect((await versions(auto)).map((v) => [v.version_no, v.name, v.saved_by])).toEqual([[1, "כלל גרסאות", owner.id]]);
    await own((q) => q("update public.automations set name = 'שם חדש', actions = $2 where id = $1", [auto, note("שנייה")]));
    await own((q) => q("update public.automations set is_active = false where id = $1", [auto]));
    await own((q) => q("update public.automations set is_active = true where id = $1", [auto]));
    // the same content again: no version
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, note("שנייה")]));
    expect((await versions(auto)).map((v) => [v.version_no, v.name])).toEqual([
      [1, "כלל גרסאות"],
      [2, "שם חדש"],
    ]);
    // nobody but the server writes or reads the table directly
    expect(await pgError(own((q) => q("select 1 from app.automation_versions")))).toMatchObject({ code: "42501" });
  });

  it("a run records the version it ran", async () => {
    const auto = await newRule("כלל הרצה");
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, note("גרסה 2")]));
    const lead = await insertLead(owner.id, org, { full_name: "ליד גרסה" });
    await asAdmin((q) => q("select app.process_outbox(5000)"));
    expect(await asAdmin(async (q) => (await one<{ v: number }>(q, "select version_no as v from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, lead])).v)).toBe(2);
  });

  it("the list: the newest first, only to who manages automations", async () => {
    const auto = await newRule("כלל רשימה");
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, note("2")]));
    const list = await own(async (q) => (await one<{ v: Array<{ version_no: number; saved_by: string }> }>(q, "select public.automation_versions($1, $2) as v", [org, auto])).v);
    expect(list.map((v) => v.version_no)).toEqual([2, 1]);
    expect(list[0].saved_by).toBe(owner.id);
    expect(await asUser(member.id, async (q) => (await one<{ v: unknown }>(q, "select public.automation_versions($1, $2) as v", [org, auto])).v)).toEqual([]);
    expect(await asUser(outsider.id, async (q) => (await one<{ v: unknown }>(q, "select public.automation_versions($1, $2) as v", [org, auto])).v)).toEqual([]);
  });

  it("going back saves the old version as a new one, keeps on/off, and only for who may edit the rule", async () => {
    const auto = await newRule("כלל שחזור");
    await own((q) => q("update public.automations set name = 'אחרי', actions = $2, is_active = false where id = $1", [auto, note("אחרי")]));
    const restore = (userId: string, version: number) =>
      asUser(userId, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.automation_version_restore($1, $2, $3) as r", [org, auto, version])).r);
    expect(await restore(member.id, 1)).toEqual({ ok: false, reason: "not_found" });
    expect(await restore(outsider.id, 1)).toEqual({ ok: false, reason: "not_found" });
    expect(await restore(owner.id, 9)).toEqual({ ok: false, reason: "not_found" });
    expect(await restore(owner.id, 1)).toEqual({ ok: true, unchanged: false });
    const row = await asAdmin((q) => one<{ name: string; actions: unknown; is_active: boolean }>(q, "select name, actions, is_active from public.automations where id = $1", [auto]));
    expect(row).toEqual({ name: "כלל שחזור", actions: [{ type: "create_note", body: "ראשונה" }], is_active: false });
    const all = await versions(auto);
    expect(all.map((v) => [v.version_no, v.restored_from])).toEqual([
      [1, null],
      [2, null],
      [3, 1],
    ]);
    // the same state again: nothing to do
    expect(await restore(owner.id, 3)).toEqual({ ok: true, unchanged: true });
    // the audit names the restore as an ordinary update by the owner
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_id = $1 and action = 'update' and actor_id = $2", [auto, owner.id]))).toBeGreaterThan(0);
  });

  it("going back runs every rule of a person's save (a flow step without the plan key is refused)", async () => {
    const target = await newRule("כלל יעד");
    const auto = await newRule("כלל עם שרשור");
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, JSON.stringify([{ type: "run_automation", automation_id: target }])]));
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, note("בלי שרשור")]));
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"automation_flows\": false}' where organization_id = $1", [org]));
    try {
      const refused = await pgError(own((q) => q("select public.automation_version_restore($1, $2, 2)", [org, auto])));
      expect(refused.hint).toBe("feature:automation_flows");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'automation_flows' where organization_id = $1", [org]));
    }
  });

  it("the newest 20 versions are kept", async () => {
    const auto = await newRule("כלל עשרים");
    for (let i = 2; i <= 25; i += 1) {
      await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, note(`גרסה ${i}`)]));
    }
    const kept = (await versions(auto)).map((v) => v.version_no);
    expect(kept).toHaveLength(20);
    expect(kept[0]).toBe(6);
    expect(kept[19]).toBe(25);
    // the prune function's delete exists in this build (021419): the table itself holds exactly 20 rows of the rule
    expect(await asAdmin((q) => count(q, "select 1 from pg_proc where proname = 'automation_versions_prune' and prosrc like '%delete from app.automation_versions%'"))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_versions where automation_id = $1", [auto]))).toBe(20);
  });

  it("no rule is left without a version", async () => {
    expect(await asAdmin((q) => count(q, "select 1 from public.automations a where not exists (select 1 from app.automation_versions v where v.automation_id = a.id)"))).toBe(0);
  });
});
