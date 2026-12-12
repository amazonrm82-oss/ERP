import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// the TS list of the waiting-leads screen (src/features/leads/waiting.ts is server-only, so it is read as text)
const CONTACT_TYPES = JSON.parse(
  /export const CONTACT_TYPES = (\[[^\]]*\]) as const;/.exec(readFileSync("src/features/leads/waiting.ts", "utf8"))![1],
) as string[];

/**
 * Owner's answer (727) ג: an automation condition "answered / not answered" for lead rules ({kind: answered, value}),
 * judged by the one existing rule (a non-private contact entry a person logged, app.lead_answered), when the run starts,
 * at a branch, at an until-wait's checks and again after a wait.
 */
describe("automation condition: the lead was answered (727 ג)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (actions: unknown[], conditions: unknown[] = [], entity = "lead") =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, $3, 'created', '{}', $4, $5) returning id",
          [org, `מענה ${++n}`, entity, JSON.stringify(conditions), JSON.stringify(actions)],
        )
      ).id,
    );
  const off = (id: string) => asAdmin((q) => q("update public.automations set is_active = false where id = $1", [id]));
  const drain = async () => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]));
      if (left === 0) return;
    }
    throw new Error("events were not processed");
  };
  const cf = (lead: string) =>
    asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'c' as v from public.leads where id = $1", [lead])).v);
  const wake = async (auto: string) => {
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = least(resume_at, now() - interval '1 second'), next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]),
    );
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const log = (lead: string, type: string, extra: { private?: boolean } = {}) =>
    own((q) =>
      q("insert into public.activities (organization_id, type, body, lead_id, is_private) values ($1, $2, 'טקסט', $3, $4)", [org, type, lead, extra.private ?? false]),
    );
  const answered = (lead: string) => asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.lead_answered($1, $2) as r", [org, lead])).r);
  // the predicate app.check_lead_responses has inline (migration 019600)
  const responseRule = (lead: string) =>
    asAdmin(
      async (q) =>
        (
          await one<{ r: boolean }>(
            q,
            `select exists (select 1 from public.activities a where a.organization_id = $1 and a.lead_id = $2
               and a.created_by is not null and a.type = any (app.contact_types()) and not a.is_private) as r`,
            [org, lead],
          )
        ).r,
    );
  const matches = (type: string, id: string, conditions: unknown[]) =>
    asAdmin(
      async (q) =>
        (await one<{ r: boolean }>(q, "select app.automation_conditions_match(app.automation_record($1, $2, $3), $4::jsonb) as r", [type, org, id, JSON.stringify(conditions)])).r,
    );
  const setField = (value: string) => ({ type: "set_field", field: "cf:c", value });

  beforeAll(async () => {
    owner = await createUser("answered-owner");
    org = await createOrg(owner.id, "עסק המענה");
    await own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'c', 'c', 'text')", [org]));
  });

  it("app.lead_answered is the waiting-leads rule: a contact entry a person logged that is not private", async () => {
    const types = await asAdmin(async (q) => (await one<{ t: string[] }>(q, "select app.contact_types() as t")).t);
    expect([...types].sort()).toEqual([...CONTACT_TYPES].sort());

    const lead = await insertLead(owner.id, org, { full_name: "ליד ללא מענה" });
    expect(await answered(lead)).toBe(false);
    await log(lead, "note", { private: true });
    expect(await answered(lead)).toBe(false);
    // an entry no person wrote (the server's) is no answer
    await asAdmin((q) => q("insert into public.activities (organization_id, type, body, lead_id, created_by) values ($1, 'call', 'מערכת', $2, null)", [org, lead]));
    expect(await answered(lead)).toBe(false);
    expect(await responseRule(lead)).toBe(false);
    await log(lead, "call");
    expect(await answered(lead)).toBe(true);
    expect(await responseRule(lead)).toBe(true);
  });

  it("is judged only on a lead; on any other record it does not hold either way", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד לשאלה" });
    expect(await matches("lead", lead, [{ kind: "answered", value: false }])).toBe(true);
    expect(await matches("lead", lead, [{ kind: "answered", value: true }])).toBe(false);
    expect(await matches("lead", lead, [{ any: [{ kind: "answered", value: true }, { field: "full_name", op: "not_empty" }] }])).toBe(true);
    await log(lead, "whatsapp");
    expect(await matches("lead", lead, [{ kind: "answered", value: true }])).toBe(true);
    expect(await matches("lead", lead, [{ kind: "answered", value: false }])).toBe(false);

    const contact = await own(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'איש') returning id", [org])).id);
    expect(await matches("contact", contact, [{ kind: "answered", value: false }])).toBe(false);
    expect(await matches("contact", contact, [{ kind: "answered", value: true }])).toBe(false);
    // the time items are still worked out, and an answered item beside them
    expect(await matches("lead", lead, [{ kind: "answered", value: true }, { kind: "hours", value: "in" }])).toBe(true);
  });

  it("a person may save the item only with a true/false value on the record itself", async () => {
    const id = await rule([{ type: "notify", to: "owner", title: "x" }], [{ kind: "answered", value: false }]);
    await off(id);
    for (const bad of [{ kind: "answered", value: "false" }, { kind: "answered" }, { kind: "answered", value: true, on: "lead" }]) {
      const err = await pgError(rule([{ type: "notify", to: "owner", title: "x" }], [bad]));
      expect(err.hint).toBe("automation:conditions");
    }
    // inside a branch too
    const branch = await pgError(rule([{ type: "branch_if", conditions: [{ kind: "answered", value: "no" }] }, setField("x"), { type: "branch_end" }]));
    expect(branch.hint).toMatch(/^automation:/);
  });

  it("the shape check is strict only for 'answered': old hours/weekday items answer as in 020785", async () => {
    const ok = (conditions: unknown) =>
      asAdmin(
        async (q) =>
          (
            await one<{ r: boolean | null }>(q, "select app.automation_actions_ok($1::jsonb) as r", [
              JSON.stringify([{ type: "branch_if", conditions }, setField("x"), { type: "branch_end" }]),
            ])
          ).r,
      );
    const item = (it: unknown) =>
      asAdmin(async (q) => (await one<{ r: boolean | null }>(q, "select app.automation_condition_item_ok($1::jsonb, true) as r", [JSON.stringify(it)])).r);
    // a malformed old item keeps 020785's NULL, which the checks let through (a stored rule stays updatable)
    expect(await item({ kind: "hours" })).toBeNull();
    expect(await item({ kind: "weekday" })).toBeNull();
    expect(await ok([{ kind: "hours" }])).toBe(true);
    // the new kind is strict
    expect(await item({ kind: "answered" })).toBe(false);
    expect(await item({ kind: "answered", value: "no" })).toBe(false);
    expect(await item({ kind: "answered", value: false })).toBe(true);
    expect(await ok([{ kind: "answered" }])).toBe(false);
    expect(await ok([{ kind: "answered", value: false }])).toBe(true);
  });

  it("after a wait, a branch on 'not answered' runs only for a lead nobody answered meanwhile", async () => {
    const auto = await rule([
      { type: "wait", amount: 1, unit: "hours" },
      { type: "branch_if", conditions: [{ kind: "answered", value: false }] },
      setField("לא נענה"),
      { type: "branch_else" },
      setField("נענה"),
      { type: "branch_end" },
    ]);
    const quiet = await insertLead(owner.id, org, { full_name: "ליד ששכחו" });
    const called = await insertLead(owner.id, org, { full_name: "ליד שהתקשרו אליו" });
    await drain();
    expect(await cf(quiet)).toBeNull();
    await log(called, "call");
    await wake(auto);
    expect(await cf(quiet)).toBe("לא נענה");
    expect(await cf(called)).toBe("נענה");
    await off(auto);
  });

  it("an until-wait on 'answered' goes on when answered and runs 'otherwise' at its end", async () => {
    const auto = await rule([
      { type: "wait", amount: 1, unit: "hours", conditions: [{ kind: "answered", value: true }] },
      { type: "wait_else" },
      setField("לא נענה בזמן"),
      { type: "wait_end" },
      setField("נענה בזמן"),
    ]);
    const quiet = await insertLead(owner.id, org, { full_name: "ליד בהמתנה" });
    const called = await insertLead(owner.id, org, { full_name: "ליד שנענה בהמתנה" });
    await drain();
    await log(called, "email");
    await asAdmin((q) => q("update app.automation_waits set next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect(await cf(called)).toBe("נענה בזמן");
    expect(await cf(quiet)).toBeNull();
    await wake(auto);
    expect(await cf(quiet)).toBe("לא נענה בזמן");
    await off(auto);
  });

  it("the rule's own 'not answered' condition is judged again after a wait", async () => {
    const auto = await rule([{ type: "wait", amount: 10, unit: "minutes" }, setField("עדיין לא נענה")], [{ kind: "answered", value: false }]);
    const quiet = await insertLead(owner.id, org, { full_name: "ליד שקט" });
    const called = await insertLead(owner.id, org, { full_name: "ליד שענו לו" });
    await drain();
    await log(called, "sms");
    await wake(auto);
    expect(await cf(quiet)).toBe("עדיין לא נענה");
    expect(await cf(called)).toBeNull();
    const reason = await asAdmin(
      async (q) => (await one<{ r: string }>(q, "select end_reason as r from app.automation_waits where automation_id = $1 and entity_id = $2", [auto, called])).r,
    );
    expect(reason).toBe("conditions");
    await off(auto);
  });

  it("the fixture's answered cases are also the SQL rule's", async () => {
    type Case = { name: string; conditions: unknown; records: unknown; ctx: unknown; expected: boolean | "error" };
    const cases = (JSON.parse(readFileSync("tests/unit/fixtures/automation-conditions.json", "utf8")) as Case[]).filter((c) => c.name.includes("answered"));
    expect(cases.length).toBeGreaterThan(5);
    for (const c of cases) {
      const got = await asAdmin(
        async (q) =>
          (await one<{ r: boolean }>(q, "select app.automation_condition_tree($1::jsonb, $2::jsonb, $3::jsonb) as r", [JSON.stringify(c.conditions), JSON.stringify(c.records), JSON.stringify(c.ctx)])).r,
      );
      expect(got, c.name).toBe(c.expected);
    }
  });
});
