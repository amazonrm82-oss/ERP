import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, addMember, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * Owner's answer (795) ג, 18 December 2026: an automation condition on a custom field marked sensitive (PRK-01) is added or
 * changed only by an owner or an admin (by membership role: never a manager, a member or a PRM-01 manage_automations
 * grantee; hint automation:sensitive_condition), in the rule's conditions, "or" groups, branches and until-waits, also
 * through a version restore; a condition the rule already holds stays saveable. The run log shows only whether a
 * condition held, never the field's value (and the run's facts, where a field_changed trigger keeps a value, are not
 * readable by clients). No text an automation makes (task, notice, deal, note, message) is filled from a custom field.
 */
describe("automation conditions on sensitive fields (owner (795) ג)", () => {
  let owner: U, admin: U, manager: U, member: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const notify = { type: "notify", to: "owner", title: "x" };
  const insertRule = (user: U, conditions: unknown[], actions: unknown[] = [notify], active = false) =>
    asUser(user.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active) values ($1, $2, 'lead', 'created', '{}', $3, $4, $5) returning id",
          [org, `רגיש ${++n}`, JSON.stringify(conditions), JSON.stringify(actions), active],
        )
      ).id,
    );
  const update = (user: U, id: string, set: { conditions?: unknown[]; actions?: unknown[]; name?: string }) =>
    asUser(user.id, async (q) => {
      const res = await q(
        "update public.automations set conditions = coalesce($2::jsonb, conditions), actions = coalesce($3::jsonb, actions), name = coalesce($4, name) where id = $1 returning id",
        [id, set.conditions ? JSON.stringify(set.conditions) : null, set.actions ? JSON.stringify(set.actions) : null, set.name ?? null],
      );
      return res.rowCount;
    });
  const fund = (value = "מכבי") => ({ field: "cf:health_fund", op: "eq", value });
  const branch = (conditions: unknown[]) => [{ type: "branch_if", conditions }, notify, { type: "branch_end" }];
  const until = (conditions: unknown[]) => [{ type: "wait", amount: 1, unit: "hours", conditions }, { type: "wait_end" }, notify];

  beforeAll(async () => {
    owner = await createUser("sens-owner");
    org = await createOrg(owner.id, "מרפאה");
    admin = await addMember(org, owner.id, "admin", "sens-admin");
    manager = await addMember(org, owner.id, "manager", "sens-manager");
    member = await addMember(org, owner.id, "member", "sens-member");
    // PRM-01: the manager and the member may manage the business's automations
    await asAdmin((q) =>
      q("insert into public.member_permissions (organization_id, user_id, permissions) values ($1, $2, '{manage_automations}'), ($1, $3, '{manage_automations}')", [
        org,
        manager.id,
        member.id,
      ]),
    );
    await asAdmin((q) =>
      q(
        `insert into public.field_definitions (organization_id, object_type, key, label, field_type, options, privacy_class) values
           ($1, 'lead', 'health_fund', 'קופת חולים', 'select', '["מכבי","כללית"]', 'sensitive'),
           ($1, 'lead', 'segment', 'פלח', 'select', '["קטן","גדול"]', null),
           ($1, 'lead', 'diet', 'תזונה', 'text', '[]', 'personal'),
           ($1, 'lead', 'later', 'בהמשך', 'select', '["א","ב"]', null),
           ($1, 'contact', 'insurance', 'ביטוח', 'select', '["א","ב"]', 'sensitive')`,
        [org],
      ),
    );
  });

  it("owners and admins add a condition on a sensitive field; a manager and a member with the right are refused", async () => {
    expect(await insertRule(owner, [fund()])).toBeTruthy();
    expect(await insertRule(admin, [{ any: [fund(), { field: "cf:segment", op: "eq", value: "קטן" }] }])).toBeTruthy();
    for (const user of [manager, member]) {
      const top = await pgError(insertRule(user, [fund()]));
      expect(top.hint, user.email).toBe("automation:sensitive_condition");
      expect(top.code).toBe("P0001");
      expect((await pgError(insertRule(user, [{ any: [fund(), { field: "cf:segment", op: "empty" }] }]))).hint).toBe("automation:sensitive_condition");
      expect((await pgError(insertRule(user, [], branch([fund()])))).hint).toBe("automation:sensitive_condition");
      expect((await pgError(insertRule(user, [], until([fund()])))).hint).toBe("automation:sensitive_condition");
      // a field that is not sensitive (also one marked "personal") is not affected
      expect(await insertRule(user, [{ field: "cf:segment", op: "eq", value: "גדול" }, { field: "cf:diet", op: "not_empty" }])).toBeTruthy();
    }
    // a leaf that does not fit its field still answers AUT-15's hint first
    expect((await pgError(insertRule(member, [{ field: "cf:health_fund", op: "eq", value: "לא קיים" }]))).hint).toBe("automation:conditions");
  });

  it("a condition the rule already holds stays saveable by a grantee; a changed one does not", async () => {
    const id = await insertRule(owner, [fund()], branch([fund("כללית")]));
    // other edits keep the held leaves (conditions and the branch)
    expect(await update(member, id, { name: "שם חדש" })).toBe(1);
    expect(await update(member, id, { conditions: [fund(), { field: "cf:segment", op: "empty" }] })).toBe(1);
    expect(await update(manager, id, { actions: [...branch([fund("כללית")]), notify] })).toBe(1);
    // moving a held leaf from the conditions into a branch keeps it held
    expect(await update(member, id, { actions: [...branch([fund()]), notify] })).toBe(1);
    // a changed value or operator is a new condition
    expect((await pgError(update(member, id, { conditions: [fund("כללית")] }))).hint).toBe("automation:sensitive_condition");
    expect((await pgError(update(member, id, { conditions: [{ field: "cf:health_fund", op: "not_empty" }] }))).hint).toBe("automation:sensitive_condition");
    expect((await pgError(update(manager, id, { actions: until([{ field: "cf:health_fund", op: "empty" }]) }))).hint).toBe("automation:sensitive_condition");
    expect(await update(admin, id, { conditions: [fund("כללית")] })).toBe(1);
  });

  it("a field that became sensitive later is a stored condition", async () => {
    const id = await insertRule(member, [{ field: "cf:later", op: "eq", value: "א" }]);
    await asAdmin((q) => q("update public.field_definitions set privacy_class = 'sensitive' where organization_id = $1 and key = 'later'", [org]));
    expect(await update(member, id, { name: "נשמר" })).toBe(1);
    expect((await pgError(update(member, id, { conditions: [{ field: "cf:later", op: "eq", value: "ב" }] }))).hint).toBe("automation:sensitive_condition");
  });

  it("a condition on a linked record's sensitive field (\"on\") is an owner's or an admin's too", async () => {
    const deal = (user: U) =>
      asUser(user.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active) values ($1, $2, 'deal', 'created', '{}', $3, $4, false) returning id",
            [org, `רגיש ${++n}`, JSON.stringify([{ field: "cf:insurance", op: "eq", value: "א", on: "contact" }]), JSON.stringify([notify])],
          )
        ).id,
      );
    expect(await deal(owner)).toBeTruthy();
    expect(await deal(admin)).toBeTruthy();
    expect((await pgError(deal(member))).hint).toBe("automation:sensitive_condition");
    expect((await pgError(deal(manager))).hint).toBe("automation:sensitive_condition");
  });

  it("a version restore that brings back a sensitive condition is an owner's or an admin's", async () => {
    const id = await insertRule(owner, [fund()]);
    expect(await update(owner, id, { conditions: [] })).toBe(1);
    const versions = await asAdmin(async (q) => (await q<{ version_no: number }>("select version_no from app.automation_versions where automation_id = $1 order by version_no", [id])).rows);
    const first = versions[0].version_no;
    // the first version is the one that holds the sensitive condition, so the member's refusal is about it
    const held = await asAdmin(async (q) => (await one<{ c: string }>(q, "select conditions::text as c from app.automation_versions where automation_id = $1 and version_no = $2", [id, first])).c);
    expect(held).toContain("cf:health_fund");
    expect((await pgError(asUser(member.id, (q) => q("select public.automation_version_restore($1, $2, $3)", [org, id, first]))))).toMatchObject({
      hint: "automation:sensitive_condition",
    });
    const restored = await asUser(admin.id, async (q) => (await one<{ r: { ok: boolean } }>(q, "select public.automation_version_restore($1, $2, $3) as r", [org, id, first])).r);
    expect(restored.ok).toBe(true);
  });

  it("the run log says only whether the condition held, never the field's value; the run's facts are server only", async () => {
    const rule = await insertRule(owner, [fund()], [...branch([fund()]), { type: "create_task", title: "לטפל ב-{{name}} {{health_fund}} {קופת חולים}" }], true);
    const lead = await insertLead(owner.id, org, { full_name: "מטופל", custom_fields: JSON.stringify({ health_fund: "מכבי" }) });
    for (let i = 0; i < 20; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      if ((await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]))) === 0) break;
    }
    const run = await asUser(owner.id, async (q) =>
      one<{ status: string; steps: unknown }>(q, "select status, steps from public.automation_runs where automation_id = $1 and entity_id = $2", [rule, lead]),
    );
    expect(run.status).toBe("success");
    expect(JSON.stringify(run.steps)).not.toContain("מכבי");
    expect(run.steps).toEqual([
      { action: "branch", status: "ok", branch: 1 },
      { action: "notify", status: "ok" },
      { action: "create_task", status: "ok" },
    ]);
    // a task an automation makes fills {{name}} only: the field's value is never filled in
    const title = await asAdmin(async (q) => (await one<{ title: string }>(q, "select title from public.tasks where organization_id = $1 and lead_id = $2", [org, lead])).title);
    expect(title).toBe("לטפל ב-מטופל {{health_fund}} {קופת חולים}");
    expect(title).not.toContain("מכבי");
    // event_facts (a field_changed trigger's watched value) is not readable by any client, the owner included
    for (const user of [owner, member]) {
      expect((await pgError(asUser(user.id, (q) => q("select event_facts from public.automation_runs where automation_id = $1", [rule])))).code).toBe("42501");
      expect(await asUser(user.id, (q) => count(q, "select id, status, steps, retry_note, version_no from public.automation_runs where automation_id = $1", [rule]))).toBe(1);
    }
    // the stored facts of a field_changed run on a custom field stay for the engine (AUT-06's retry)
    const watch = await insertRule(owner, [], [notify], true).then(async (id) => {
      await asAdmin((q) => q("update public.automations set trigger_type = 'field_changed', trigger_config = '{\"field\":\"cf:health_fund\"}' where id = $1", [id]));
      return id;
    });
    await asAdmin((q) => q("update public.leads set custom_fields = custom_fields || '{\"health_fund\":\"כללית\"}' where id = $1", [lead]));
    for (let i = 0; i < 20; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      if ((await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]))) === 0) break;
    }
    const facts = await asAdmin(async (q) => (await q<{ event_facts: unknown; steps: unknown }>("select event_facts, steps from public.automation_runs where automation_id = $1", [watch])).rows);
    expect(facts.length).toBe(1);
    expect(JSON.stringify(facts[0].steps)).not.toContain("כללית");
  });

  it("a message template can never hold a custom field: the merge fields are a closed list", async () => {
    const fields = await asAdmin(async (q) => (await one<{ f: string[] }>(q, "select app.message_merge_fields() as f")).f);
    expect(fields).not.toContain("קופת חולים");
    expect(fields.some((f) => f.startsWith("cf:") || f.includes("health_fund"))).toBe(false);
    const refused = await pgError(
      asUser(owner.id, (q) =>
        q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'קופה', 'sms', 'marketing', 'שלום {קופת חולים}')", [org]),
      ),
    );
    expect(refused.hint).toBe("message_template:field");
  });
});
