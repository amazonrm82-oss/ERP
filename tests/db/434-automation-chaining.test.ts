import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * AUT-12 (owner's answers (581) א, (582) ב, (583) ב): a change an automation makes starts other automations up to depth 3,
 * a loop or the depth stops the run with a log entry and one notice, and an explicit "run automation" step; all from the plan
 * key automation_flows (pro and up).
 */
describe("automation chaining (AUT-12)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (trigger: string, config: Record<string, unknown>, actions: unknown[], entity = "lead", active = true) =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [org, `שרשרת ${++n}`, entity, trigger, JSON.stringify(config), JSON.stringify(actions), active],
        )
      ).id,
    );
  const off = (id: string) => asAdmin((q) => q("update public.automations set is_active = false where id = $1", [id]));
  const runsOf = (auto: string, record: string) =>
    asAdmin(async (q) =>
      (
        await q<{ status: string; chain: string[] | null; error: string | null; run_key: string }>(
          "select status, chain, steps -> 0 ->> 'error' as error, run_key from public.automation_runs where automation_id = $1 and entity_id = $2 order by created_at",
          [auto, record],
        )
      ).rows,
    );
  const drain = async () => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) => count(q, "select 1 from public.outbox_events where organization_id = $1 and processed_at is null", [org]));
      if (left === 0) return;
    }
    throw new Error("events were not processed");
  };
  const setFlows = (on: boolean | null) =>
    asAdmin((q) =>
      q(
        on === null
          ? "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) - 'automation_flows' where organization_id = $1"
          : "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('automation_flows', $2::boolean) where organization_id = $1",
        on === null ? [org] : [org, on],
      ),
    );
  const stopNotices = (auto: string) =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'system' and entity_id = $2 and title like 'אוטומציה נעצרה%'", [org, auto]));
  const field = (key: string) =>
    own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', $2, $2, 'text')", [org, key]));
  const setCf = (lead: string, key: string, value: string) =>
    own((q) => q(`update public.leads set custom_fields = jsonb_build_object('$merge', jsonb_build_object($2::text, $3::text)) where id = $1`, [lead, key, value]));

  beforeAll(async () => {
    owner = await createUser("chain-owner");
    org = await createOrg(owner.id, "עסק השרשראות");
    for (const key of ["a1", "a2", "a3", "a4", "p1", "p2", "x1", "w1", "z1"]) await field(key);
  });

  it("the plan key: pro and business on, personal and basic off", async () => {
    const plans = await asAdmin(async (q) =>
      (await q<{ key: string; on: boolean }>("select key, (features ->> 'automation_flows')::boolean as on from public.plans where key in ('personal', 'basic', 'pro', 'business') order by key")).rows,
    );
    expect(Object.fromEntries(plans.map((p) => [p.key, p.on]))).toEqual({ basic: false, business: true, personal: false, pro: true });
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select (app.plan_key_defaults() -> 'features' ->> 'automation_flows')::boolean as v")).v)).toBe(false);
  });

  it("an automation's change starts the next rule, with the chain on the run", async () => {
    const first = await rule("field_changed", { field: "cf:x1" }, [{ type: "set_field", field: "cf:a1", value: "מהראשון" }]);
    const second = await rule("field_changed", { field: "cf:a1" }, [{ type: "set_field", field: "cf:a2", value: "מהשני" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד שרשרת" });
    await drain();
    await setCf(lead, "x1", "התחלה");
    await drain();
    expect((await runsOf(first, lead)).map((r) => [r.status, r.chain])).toEqual([["success", [first]]]);
    expect((await runsOf(second, lead)).map((r) => [r.status, r.chain])).toEqual([["success", [first, second]]]);
    expect(await asAdmin(async (q) => (await one<{ v: string }>(q, "select custom_fields ->> 'a2' as v from public.leads where id = $1", [lead])).v)).toBe("מהשני");
    // the chained event carries the chain; an automation event with no chain (a server path) is handled at once, as before
    const chained = await asAdmin(async (q) =>
      (await q<{ chain: string[] | null }>("select payload -> 'chain' as chain from public.outbox_events where entity_id = $1 and payload ->> 'origin' = 'automation' order by id", [lead])).rows,
    );
    expect(chained.map((e) => e.chain)).toEqual([[first], [first, second]]);
    const plain = await asAdmin(async (q) => {
      await q("select set_config('app.automation_running', 'on', true)");
      await q("update public.leads set custom_fields = custom_fields || '{\"a1\": \"שרת\"}' where id = $1", [lead]);
      return (await one<{ processed: boolean; chain: unknown }>(q, "select processed_at is not null as processed, payload -> 'chain' as chain from public.outbox_events where entity_id = $1 order by id desc limit 1", [lead]));
    });
    expect(plain).toEqual({ processed: true, chain: null });
    await drain();
    expect(await runsOf(second, lead)).toHaveLength(1);
    await off(first);
    await off(second);
  });

  it("without the plan key an automation's change starts nothing, exactly as before", async () => {
    const first = await rule("field_changed", { field: "cf:x1" }, [{ type: "set_field", field: "cf:p1", value: "בלי מפתח" }]);
    const second = await rule("field_changed", { field: "cf:p1" }, [{ type: "create_note", body: "לא אמור לרוץ" }]);
    await setFlows(false);
    try {
      const lead = await insertLead(owner.id, org, { full_name: "ליד בלי מפתח" });
      await drain();
      await setCf(lead, "x1", "ערך");
      await drain();
      expect(await runsOf(first, lead)).toHaveLength(1);
      expect(await runsOf(second, lead)).toHaveLength(0);
      const events = await asAdmin(async (q) =>
        (await q<{ chain: unknown }>("select payload -> 'chain' as chain from public.outbox_events where entity_id = $1 and payload ->> 'origin' = 'automation'", [lead])).rows,
      );
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.chain === null)).toBe(true);
    } finally {
      await setFlows(null);
      await off(first);
      await off(second);
    }
  });

  it("a chain stops after 3 rules: the 4th is logged as skipped and the owners hear once a day", async () => {
    const r1 = await rule("field_changed", { field: "cf:x1" }, [{ type: "set_field", field: "cf:a1", value: "1" }]);
    const r2 = await rule("field_changed", { field: "cf:a1" }, [{ type: "set_field", field: "cf:a2", value: "2" }]);
    const r3 = await rule("field_changed", { field: "cf:a2" }, [{ type: "set_field", field: "cf:a3", value: "3" }]);
    const r4 = await rule("field_changed", { field: "cf:a3" }, [{ type: "set_field", field: "cf:a4", value: "4" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד עומק" });
    await drain();
    await setCf(lead, "x1", "עומק");
    await drain();
    expect((await runsOf(r3, lead)).map((r) => [r.status, r.chain])).toEqual([["success", [r1, r2, r3]]]);
    expect((await runsOf(r4, lead)).map((r) => [r.status, r.error])).toEqual([["skipped", "automation chain too deep"]]);
    expect(await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'a4' as v from public.leads where id = $1", [lead])).v)).toBeNull();
    expect(await stopNotices(r4)).toBe(1);
    // a second lead the same day: logged again, no second notice
    const again = await insertLead(owner.id, org, { full_name: "ליד עומק 2" });
    await drain();
    await setCf(again, "x1", "עומק");
    await drain();
    expect((await runsOf(r4, again)).map((r) => r.error)).toEqual(["automation chain too deep"]);
    expect(await stopNotices(r4)).toBe(1);
    // a depth stop is not a failure: no retry planned, no "automation failed" notice
    expect(await asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and next_retry_at is not null", [r4]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and type = 'automation_failed'", [r4]))).toBe(0);
    // and it does not count toward the 20 runs a day per rule and record
    await asAdmin((q) =>
      q(
        `insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
         select $1, $2, 'lead', $3, 'event:depth-' || g, 'skipped', '[{"action": null, "status": "error", "error": "automation chain too deep"}]'
           from generate_series(1, 20) g`,
        [org, r4, lead],
      ),
    );
    const now = await own(async (q) => (await one<{ a: { status: string } }>(q, "select public.run_automation_now($1, $2) as a", [r4, lead])).a);
    expect(now.status).toBe("success");
    for (const id of [r1, r2, r3, r4]) await off(id);
  });

  it("owner (591) ב: an automation's change never starts that same automation again: silent, no run row, no notice", async () => {
    // a rule that writes the field it watches: one run, nothing else
    const self = await rule("field_changed", { field: "cf:w1" }, [{ type: "set_field", field: "cf:w1", value: "מהכלל" }]);
    const one1 = await insertLead(owner.id, org, { full_name: "ליד שדה עצמי" });
    await drain();
    await setCf(one1, "w1", "אדם");
    await drain();
    expect((await runsOf(self, one1)).map((r) => [r.status, r.error])).toEqual([["success", null]]);
    expect(await stopNotices(self)).toBe(0);
    await off(self);
    // A -> B -> A: the second A is the same automation again, so silent too
    const l1 = await rule("field_changed", { field: "cf:p1" }, [{ type: "set_field", field: "cf:p2", value: "מהראשון" }]);
    const l2 = await rule("field_changed", { field: "cf:p2" }, [{ type: "set_field", field: "cf:p1", value: "מהשני" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד לולאה" });
    await drain();
    await setCf(lead, "p1", "אדם");
    await drain();
    expect((await runsOf(l1, lead)).map((r) => [r.status, r.error])).toEqual([["success", null]]);
    expect((await runsOf(l2, lead)).map((r) => [r.status, r.chain])).toEqual([["success", [l1, l2]]]);
    expect(await stopNotices(l1)).toBe(0);
    expect(await stopNotices(l2)).toBe(0);
    await off(l1);
    await off(l2);
  });

  it("the step run_automation runs another rule of the same record type, with the chain", async () => {
    const target = await rule("field_changed", { field: "cf:z1" }, [{ type: "set_field", field: "cf:a4", value: "מהמופעל" }]);
    const caller = await rule("created", {}, [{ type: "run_automation", automation_id: target }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד מפעיל" });
    await drain();
    expect((await runsOf(caller, lead)).map((r) => r.status)).toEqual(["success"]);
    const ran = await runsOf(target, lead);
    expect(ran.map((r) => [r.status, r.chain])).toEqual([["success", [caller, target]]]);
    expect(ran[0].run_key.startsWith("chain:")).toBe(true);
    expect(await asAdmin(async (q) => (await one<{ v: string }>(q, "select custom_fields ->> 'a4' as v from public.leads where id = $1", [lead])).v)).toBe("מהמופעל");
    // a switched-off target: the step fails with the reason
    await off(target);
    const second = await insertLead(owner.id, org, { full_name: "ליד מפעיל 2" });
    await drain();
    expect(await asAdmin(async (q) => (await one<{ e: string }>(q, "select steps -> 0 ->> 'error' as e from public.automation_runs where automation_id = $1 and entity_id = $2", [caller, second])).e)).toBe(
      "the automation to run is off",
    );
    await off(caller);
    // a target whose trigger is not in the plan: the step says so
    const paid = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'תשלום', 'lead', 'payment_received', '[{\"type\": \"create_note\", \"body\": \"x\"}]') returning id",
          [org],
        )
      ).id,
    );
    const caller2 = await rule("created", {}, [{ type: "run_automation", automation_id: paid }]);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"payments\": false}' where organization_id = $1", [org]));
    try {
      const third = await insertLead(owner.id, org, { full_name: "ליד מפעיל 3" });
      await drain();
      expect(await asAdmin(async (q) => (await one<{ e: string }>(q, "select steps -> 0 ->> 'error' as e from public.automation_runs where automation_id = $1 and entity_id = $2", [caller2, third])).e)).toBe(
        "the automation to run is not in the plan",
      );
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'payments' where organization_id = $1", [org]));
    }
    await off(caller2);
    await off(paid);
  });

  it("a button rule runs only from a button: refused at save from another rule, and at run from an event", async () => {
    const button = await rule("manual", {}, [{ type: "set_field", field: "cf:a4", value: "מכפתור" }]);
    expect(
      (await pgError(own((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'אירוע', 'lead', 'created', $2)", [org, JSON.stringify([{ type: "run_automation", automation_id: button }])])))).hint,
    ).toBe("automation:run_manual");
    // a server-written event rule naming it: the step refuses, the button rule does not run
    const event = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'אירוע שרת', 'lead', 'created', $2) returning id", [org, JSON.stringify([{ type: "run_automation", automation_id: button }])])).id,
    );
    const lead = await insertLead(owner.id, org, { full_name: "ליד כפתור מאירוע" });
    await drain();
    expect(await asAdmin(async (q) => (await one<{ e: string }>(q, "select steps -> 0 ->> 'error' as e from public.automation_runs where automation_id = $1 and entity_id = $2", [event, lead])).e)).toBe(
      "a button automation runs only from a button",
    );
    expect(await runsOf(button, lead)).toHaveLength(0);
    await off(event);
    // a button rule may run another button rule when a person presses
    const outer = await rule("manual", {}, [{ type: "run_automation", automation_id: button }]);
    const answer = await own(async (q) => (await one<{ a: Record<string, unknown> }>(q, "select public.run_manual_automation($1, $2, $3) as a", [org, outer, lead])).a);
    expect(answer).toMatchObject({ ok: true });
    expect((await runsOf(button, lead)).map((r) => r.status)).toEqual(["success"]);
    await off(outer);
    await off(button);
  });

  it("the step that would run a rule already in the chain does not run it: a warning, no notice, not a failure", async () => {
    const back = await rule("field_changed", { field: "cf:z1" }, [{ type: "create_note", body: "לא אמור לרוץ" }]);
    const caller = await rule("created", {}, [{ type: "run_automation", automation_id: back }]);
    await asAdmin((q) => q("update public.automations set actions = $2 where id = $1", [back, JSON.stringify([{ type: "run_automation", automation_id: caller }])]));
    const lead = await insertLead(owner.id, org, { full_name: "ליד מפעיל לולאה" });
    await drain();
    const backRun = await asAdmin(async (q) =>
      one<{ status: string; s: string; w: string; chain: string[] }>(
        q,
        "select status, steps -> 0 ->> 'status' as s, steps -> 0 ->> 'warning' as w, chain from public.automation_runs where automation_id = $1 and entity_id = $2",
        [back, lead],
      ),
    );
    expect(backRun).toEqual({ status: "success", s: "ok", w: "the automation to run is already in this chain", chain: [caller, back] });
    expect(await stopNotices(back)).toBe(0);
    await off(caller);
    await off(back);
  });

  it("a person's save: the step needs the plan key, an existing rule of the same type, never the rule itself", async () => {
    const leadRule = await rule("field_changed", { field: "cf:z1" }, [{ type: "create_note", body: "x" }]);
    const contactRule = await rule("manual", {}, [{ type: "create_note", body: "x" }], "contact");
    const bad = (actions: unknown[]) =>
      pgError(own((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'רע', 'lead', 'created', $2)", [org, JSON.stringify(actions)])));
    expect((await bad([{ type: "run_automation", automation_id: contactRule }])).hint).toBe("automation:run_automation");
    expect((await bad([{ type: "run_automation", automation_id: "00000000-0000-4000-8000-000000000000" }])).hint).toBe("automation:run_automation");
    expect((await bad([{ type: "run_automation" }])).hint).toBe("automation:run_automation");
    // itself
    const self = await rule("created", {}, [{ type: "create_note", body: "x" }]);
    expect(
      (await pgError(own((q) => q("update public.automations set actions = $2 where id = $1", [self, JSON.stringify([{ type: "run_automation", automation_id: self }])])))).hint,
    ).toBe("automation:run_automation");
    // a rule of another business
    const stranger = await createUser("chain-stranger");
    const otherOrg = await createOrg(stranger.id, "עסק זר");
    const foreign = await asUser(stranger.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'זר', 'lead', 'manual', '[{\"type\": \"create_note\", \"body\": \"x\"}]') returning id", [otherOrg])).id,
    );
    expect((await bad([{ type: "run_automation", automation_id: foreign }])).hint).toBe("automation:run_automation");
    // without the key
    await setFlows(false);
    try {
      expect((await bad([{ type: "run_automation", automation_id: leadRule }])).hint).toBe("feature:automation_flows");
    } finally {
      await setFlows(null);
    }
    await off(leadRule);
    await off(self);
  });

  it("at run time a rule with a flow step is skipped without the key, and logged", async () => {
    const target = await rule("field_changed", { field: "cf:z1" }, [{ type: "create_note", body: "x" }]);
    const caller = await rule("created", {}, [{ type: "run_automation", automation_id: target }]);
    const button = await rule("manual", {}, [{ type: "run_automation", automation_id: target }]);
    await setFlows(false);
    try {
      const lead = await insertLead(owner.id, org, { full_name: "ליד בלי מפתח בהרצה" });
      await drain();
      expect((await runsOf(caller, lead)).map((r) => [r.status, r.error])).toEqual([["skipped", "advanced automations are not in the plan"]]);
      expect(await runsOf(target, lead)).toHaveLength(0);
      // the manual button answers 'feature'
      const answer = await own(async (q) => (await one<{ a: Record<string, unknown> }>(q, "select public.run_manual_automation($1, $2, $3) as a", [org, button, lead])).a);
      expect(answer).toEqual({ ok: false, reason: "limit", detail: "feature" });
      await off(button);
    } finally {
      await setFlows(null);
      await off(caller);
      await off(target);
    }
  });

  it("a nested run keeps the outer run's settings: steps after the step still run as an automation", async () => {
    const target = await rule("field_changed", { field: "cf:z1" }, [{ type: "create_note", body: "פנימי" }]);
    const caller = await rule("created", {}, [{ type: "run_automation", automation_id: target }, { type: "set_field", field: "cf:p2", value: "אחרי" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד הגדרות" });
    await drain();
    expect((await runsOf(caller, lead)).map((r) => r.status)).toEqual(["success"]);
    // the set_field after the nested run was still an automation's change (chained, carrying the outer chain)
    const ev = await asAdmin(async (q) =>
      (await one<{ origin: string; chain: string[] }>(q, "select payload ->> 'origin' as origin, payload -> 'chain' as chain from public.outbox_events where entity_id = $1 and event_type = 'lead.updated' and payload -> 'changed' ? 'cf:p2'", [lead])),
    );
    expect(ev).toEqual({ origin: "automation", chain: [caller] });
    await off(caller);
    await off(target);
  });

  it("AUT-06: a retried step's change carries the run's chain; a run of the explicit step is not retried", async () => {
    const tag = await own(async (q) => (await one<{ id: string }>(q, "insert into public.tags (organization_id, name) values ($1, 'שרשרת') returning id", [org])).id);
    const before = await rule("manual", {}, [{ type: "create_note", body: "x" }]);
    const retried = await rule("created", {}, [{ type: "add_tag", tag_id: tag }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד ניסיון חוזר" });
    await drain();
    const run = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps, chain, next_retry_at, event_facts)
           values ($1, $2, 'lead', $3, 'event:retry-test', 'failed', '[{"action": "add_tag", "status": "error", "error": "x"}]', $4, now() - interval '1 minute', '{}')
           returning id`,
          [org, retried, lead, JSON.stringify([before, retried])],
        )
      ).id,
    );
    await asAdmin((q) => q("update public.leads set tag_ids = '{}' where id = $1", [lead]));
    await asAdmin((q) => q("select app.retry_automation_run($1)", [run]));
    const ev = await asAdmin(async (q) =>
      (await one<{ chain: string[] }>(q, "select payload -> 'chain' as chain from public.outbox_events where entity_id = $1 and payload ->> 'origin' = 'automation' and payload -> 'changed' ? 'tag_ids' order by id desc limit 1", [lead])),
    );
    expect(ev.chain).toEqual([before, retried]);
    // a failed run of the explicit step gets no retry plan
    const plan = await asAdmin(async (q) => {
      const id = (
        await one<{ id: string }>(q, "insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status) values ($1, $2, 'lead', $3, 'chain:test', 'success') returning id", [org, retried, lead])
      ).id;
      await q("update public.automation_runs set status = 'failed' where id = $1", [id]);
      return one<{ next: string | null }>(q, "select next_retry_at as next from public.automation_runs where id = $1", [id]);
    });
    expect(plan.next).toBeNull();
    await off(retried);
    await off(before);
  });
});
