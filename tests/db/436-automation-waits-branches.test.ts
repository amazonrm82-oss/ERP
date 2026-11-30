import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * AUT-10 (owner's answers (576) ב, (577) ב, (578) ב, (579) א, (583) ב): waits of a fixed time (up to 365 days) or until a
 * condition holds (else the "otherwise" section), and branches of up to 5 sections plus "otherwise"; a waiting run continues
 * with the version it started with; a rule switched off stops its waiting runs.
 */
describe("automation waits and branches (AUT-10)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (trigger: string, actions: unknown[], config: Record<string, unknown> = {}) =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'lead', $3, $4, $5) returning id",
          [org, `זרימה ${++n}`, trigger, JSON.stringify(config), JSON.stringify(actions)],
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
  const cf = (lead: string, key: string) =>
    asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> $2 as v from public.leads where id = $1", [lead, key])).v);
  const runOf = (auto: string, lead: string) =>
    asAdmin((q) =>
      one<{ status: string; steps: Array<Record<string, unknown>> }>(q, "select status, steps from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, lead]),
    );
  const waitsOf = (auto: string, lead: string) =>
    asAdmin(async (q) =>
      (await q<{ id: string; kind: string; ended_at: string | null; end_reason: string | null }>("select id, kind, ended_at, end_reason from app.automation_waits where automation_id = $1 and entity_id = $2 order by created_at", [auto, lead])).rows,
    );
  // makes the open waits of a rule due now, then runs the job
  const wake = async (auto: string, perOrg = 100) => {
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = least(resume_at, now() - interval '1 second'), next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]),
    );
    return asAdmin(async (q) => (await one<{ c: number }>(q, "select app.resume_automation_waits($1, 1000) as c", [perOrg])).c);
  };
  const check = async (auto: string) => {
    await asAdmin((q) => q("update app.automation_waits set next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const set = (key: string, value: string) => ({ type: "set_field", field: `cf:${key}`, value });
  const emailFilled = [{ field: "email", op: "not_empty" }];
  const phoneFilled = [{ field: "phone", op: "not_empty" }];
  const parse = (actions: unknown) => asAdmin(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select app.automation_flow_parse($1) as p", [JSON.stringify(actions)])).p);

  beforeAll(async () => {
    owner = await createUser("flow-owner");
    org = await createOrg(owner.id, "עסק הזרימות");
    for (const key of ["w", "b", "c"]) {
      await own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', $2, $2, 'text')", [org, key]));
    }
  });

  it("the parser: shapes, bounds and depth", async () => {
    const ok = await parse([{ type: "branch_if", conditions: emailFilled }, set("b", "1"), { type: "branch_else" }, set("b", "2"), { type: "branch_end" }]);
    expect(ok).toEqual({ blocks: { "1": { kind: "branch", sections: [1], else: 3, end: 5 }, "3": { end: 5 } } });
    expect(await parse([{ type: "wait", amount: 3, unit: "days", conditions: emailFilled }, { type: "wait_else" }, set("b", "x"), { type: "wait_end" }])).toEqual({
      blocks: { "1": { kind: "wait", else: 2, end: 4 }, "2": { end: 4 } },
    });
    expect(await parse([{ type: "wait", amount: 365, unit: "days" }])).toEqual({ blocks: {} });
    expect(await parse([{ type: "wait", amount: 366, unit: "days" }])).toEqual({ problem: "wait" });
    expect(await parse([{ type: "wait", amount: 0, unit: "minutes" }])).toEqual({ problem: "wait" });
    expect(await parse([{ type: "wait", amount: 1, unit: "weeks" }])).toEqual({ problem: "wait" });
    expect(await parse([{ type: "branch_if", conditions: emailFilled }, set("b", "1")])).toEqual({ problem: "shape" });
    expect(await parse([{ type: "branch_if", conditions: [] }, { type: "branch_end" }])).toEqual({ problem: "conditions" });
    expect(await parse([{ type: "branch_if" }, { type: "branch_end" }])).toEqual({ problem: "conditions" });
    expect(await parse([{ type: "branch_end" }])).toEqual({ problem: "shape" });
    expect(await parse([{ type: "branch_if", conditions: emailFilled }, { type: "branch_else" }, { type: "branch_elif", conditions: emailFilled }, { type: "branch_end" }])).toEqual({ problem: "shape" });
    // at most 5 sections with a condition
    const five = [{ type: "branch_if", conditions: emailFilled }, ...Array.from({ length: 4 }, () => ({ type: "branch_elif", conditions: emailFilled }))];
    expect(await parse([...five, { type: "branch_else" }, { type: "branch_end" }])).toEqual(expect.objectContaining({ blocks: expect.any(Object) }));
    expect(await parse([...five, { type: "branch_elif", conditions: emailFilled }, { type: "branch_end" }])).toEqual({ problem: "branches" });
    // an until-wait is followed at once by its "otherwise" or its end
    expect(await parse([{ type: "wait", amount: 1, unit: "days", conditions: emailFilled }, set("b", "1"), { type: "wait_end" }])).toEqual({ problem: "wait_shape" });
    // two levels of blocks, not three
    const open = { type: "branch_if", conditions: emailFilled };
    const end = { type: "branch_end" };
    expect(await parse([open, open, set("b", "1"), end, end])).toEqual(expect.objectContaining({ blocks: expect.any(Object) }));
    expect(await parse([open, open, open, end, end, end])).toEqual({ problem: "depth" });
    // at most 20 steps that do work and 10 waits
    expect(await parse(Array.from({ length: 21 }, () => set("b", "1")))).toEqual({ problem: "too_many" });
    expect(await parse(Array.from({ length: 11 }, () => ({ type: "wait", amount: 1, unit: "minutes" })))).toEqual({ problem: "too_many" });
  });

  it("a wait amount is a whole JSON number: 5.0 is refused, as the builder refuses it", async () => {
    const raw = (text: string) => asAdmin(async (q) => (await one<{ p: Record<string, unknown> }>(q, "select app.automation_flow_parse($1::jsonb) as p", [text])).p);
    expect(await raw('[{"type": "wait", "amount": 5.0, "unit": "days"}]')).toEqual({ problem: "wait" });
    expect(await raw('[{"type": "wait", "amount": 5, "unit": "days"}]')).toEqual({ blocks: {} });
  });

  it("more than 10 steps: a flow saves and runs; a rule without waits or branches keeps its 10", async () => {
    const notes = Array.from({ length: 11 }, (_, i) => ({ type: "create_note", body: `הערה ${i}` }));
    const auto = await rule("created", [{ type: "branch_if", conditions: emailFilled }, ...notes, { type: "branch_end" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד ארוך", email: "long@x.co" });
    await drain();
    expect((await runOf(auto, lead)).status).toBe("success");
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where lead_id = $1 and body like 'הערה %'", [lead]))).toBe(11);
    await off(auto);
    // every writer, the server too
    expect(
      await pgError(asAdmin((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'ארוך', 'lead', 'created', $2)", [org, JSON.stringify(notes)]))),
    ).toMatchObject({ code: "23514" });
  });

  it("a button's rule never waits: refused at save, and at run", async () => {
    const wait = [{ type: "wait", amount: 1, unit: "days" }, set("c", "אחרי")];
    expect(
      await pgError(own((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'כפתור', 'lead', 'manual', $2)", [org, JSON.stringify(wait)]))),
    ).toMatchObject({ hint: "automation:manual_wait" });
    // turning a waiting rule into a button rule is refused too
    const auto = await rule("created", wait);
    await off(auto);
    expect(await pgError(own((q) => q("update public.automations set trigger_type = 'manual', trigger_config = '{}' where id = $1", [auto])))).toMatchObject({
      hint: "automation:manual_wait",
    });
    // a server-written one stops at the wait
    const button = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'כפתור שרת', 'lead', 'manual', $2) returning id", [org, JSON.stringify(wait)])).id,
    );
    const lead = await insertLead(owner.id, org, { full_name: "ליד כפתור" });
    await drain();
    await own((q) => q("select public.run_manual_automation($1, $2, $3)", [org, button, lead]));
    const run = await runOf(button, lead);
    expect(run.status).toBe("failed");
    expect(run.steps).toEqual([{ action: "wait", status: "error", error: "a button automation cannot wait" }]);
    expect(await waitsOf(button, lead)).toEqual([]);
    expect(await cf(lead, "c")).toBeNull();
    await off(button);
  });

  it("an until-wait backs off: 5 minutes, 15 minutes, then hourly, never past its deadline; it keeps its trigger", async () => {
    const auto = await rule("created", [{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_end" }, set("c", "הגיע")]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בדיקות" });
    await drain();
    const gap = () =>
      asAdmin((q) =>
        one<{ minutes: number; checks: number; trigger: string; capped: boolean }>(
          q,
          "select round(extract(epoch from next_check_at - now()) / 60)::int as minutes, checks, trigger_type as trigger, next_check_at <= resume_at as capped from app.automation_waits where automation_id = $1 and entity_id = $2",
          [auto, lead],
        ),
      );
    expect(await gap()).toMatchObject({ minutes: 5, checks: 0, trigger: "created", capped: true });
    await check(auto);
    expect(await gap()).toMatchObject({ minutes: 15, checks: 1 });
    await check(auto);
    expect(await gap()).toMatchObject({ minutes: 60, checks: 2 });
    // near the deadline the next check is the deadline itself
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() + interval '10 minutes' where automation_id = $1", [auto]));
    await check(auto);
    expect(await gap()).toMatchObject({ minutes: 10, checks: 3, capped: true });
    await off(auto);
  });

  it("the parser answers as flowProblem() on the shared fixture", async () => {
    const cases = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/automation-flows.json"), "utf8")) as Array<{ name: string; problem: string | null; actions: unknown[] }>;
    for (const c of cases) {
      const parsed = await parse(c.actions);
      expect(typeof parsed.problem === "string" ? parsed.problem : null, c.name).toBe(c.problem);
    }
  });

  it("a person's save: needs the plan key and a valid shape", async () => {
    const bad = (actions: unknown[]) =>
      pgError(own((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'רע', 'lead', 'created', $2)", [org, JSON.stringify(actions)])));
    expect(await bad([{ type: "branch_if", conditions: emailFilled }, set("b", "1")])).toMatchObject({ hint: "automation:flow" });
    expect(await bad([{ type: "wait", amount: 400, unit: "days" }])).toMatchObject({ hint: "automation:flow" });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"automation_flows\": false}' where organization_id = $1", [org]));
    try {
      expect(await bad([{ type: "wait", amount: 1, unit: "days" }])).toMatchObject({ hint: "feature:automation_flows" });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'automation_flows' where organization_id = $1", [org]));
    }
  });

  it("a fixed wait: the run waits, then continues with the version it started with", async () => {
    const auto = await rule("created", [set("w", "לפני"), { type: "wait", amount: 2, unit: "days" }, set("c", "אחרי")]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד ממתין" });
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    expect(await cf(lead, "w")).toBe("לפני");
    expect(await cf(lead, "c")).toBeNull();
    // not due yet: nothing happens
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect((await runOf(auto, lead)).status).toBe("waiting");
    // the rule is changed meanwhile: the waiting run keeps its own steps (579 א)
    await own((q) => q("update public.automations set actions = $2 where id = $1", [auto, JSON.stringify([set("w", "לפני"), { type: "wait", amount: 2, unit: "days" }, set("c", "גרסה חדשה")])]));
    expect(await wake(auto)).toBe(1);
    expect(await cf(lead, "c")).toBe("אחרי");
    const run = await runOf(auto, lead);
    expect(run.status).toBe("success");
    expect(run.steps.map((s) => s.action)).toEqual(["set_field", "wait", "set_field"]);
    expect((await waitsOf(auto, lead)).map((w) => w.end_reason)).toEqual(["resumed"]);
    // the step after the wait is an automation's change carrying the run's chain
    const ev = await asAdmin((q) =>
      one<{ origin: string; chain: string[] }>(q, "select payload ->> 'origin' as origin, payload -> 'chain' as chain from public.outbox_events where entity_id = $1 and payload -> 'changed' ? 'cf:c'", [lead]),
    );
    expect(ev).toEqual({ origin: "automation", chain: [auto] });
    await off(auto);
  });

  it("a rule switched off stops its waiting runs; a record in the bin and a plan without the key end them too", async () => {
    const auto = await rule("created", [{ type: "wait", amount: 10, unit: "minutes" }, set("c", "לא אמור")]);
    const a = await insertLead(owner.id, org, { full_name: "ליד כיבוי" });
    await drain();
    await off(auto);
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect((await runOf(auto, a)).status).toBe("stopped");
    expect((await runOf(auto, a)).steps.at(-1)).toEqual({ action: "wait", status: "error", error: "the automation was switched off while waiting" });
    expect((await waitsOf(auto, a)).map((w) => w.end_reason)).toEqual(["rule_off"]);
    expect(await cf(a, "c")).toBeNull();
    // no "automation failed" notice for a stopped run
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and type = 'automation_failed'", [auto]))).toBe(0);

    await asAdmin((q) => q("update public.automations set is_active = true where id = $1", [auto]));
    const b = await insertLead(owner.id, org, { full_name: "ליד בסל" });
    await drain();
    await own((q) => q("update public.leads set deleted_at = now() where id = $1", [b]));
    await wake(auto);
    expect((await waitsOf(auto, b)).map((w) => w.end_reason)).toEqual(["record_gone"]);

    const c = await insertLead(owner.id, org, { full_name: "ליד בלי מפתח" });
    await drain();
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"automation_flows\": false}' where organization_id = $1", [org]));
    try {
      await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
      expect((await waitsOf(auto, c)).map((w) => w.end_reason)).toEqual(["feature_off"]);
      expect((await runOf(auto, c)).status).toBe("stopped");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides - 'automation_flows' where organization_id = $1", [org]));
    }
    await off(auto);
  });

  it("a branch: the first section whose conditions hold, else the otherwise section; then the steps after it", async () => {
    const auto = await rule("created", [
      { type: "branch_if", conditions: emailFilled },
      set("b", "אימייל"),
      { type: "branch_elif", conditions: phoneFilled },
      set("b", "טלפון"),
      { type: "branch_else" },
      set("b", "אין"),
      { type: "branch_end" },
      set("c", "אחרי"),
    ]);
    const both = await insertLead(owner.id, org, { full_name: "שניהם", email: "a@b.co", phone: "0501234567" });
    const phone = await insertLead(owner.id, org, { full_name: "טלפון", phone: "0507654321" });
    const none = await insertLead(owner.id, org, { full_name: "כלום" });
    await drain();
    expect([await cf(both, "b"), await cf(phone, "b"), await cf(none, "b")]).toEqual(["אימייל", "טלפון", "אין"]);
    expect([await cf(both, "c"), await cf(phone, "c"), await cf(none, "c")]).toEqual(["אחרי", "אחרי", "אחרי"]);
    expect((await runOf(auto, phone)).steps).toEqual([
      { action: "branch", status: "ok", branch: 2 },
      expect.objectContaining({ action: "set_field", status: "ok" }),
      expect.objectContaining({ action: "set_field", status: "ok" }),
    ]);
    // no otherwise section: nothing runs in the block
    await off(auto);
    const bare = await rule("created", [{ type: "branch_if", conditions: emailFilled }, set("b", "אימייל"), { type: "branch_end" }, set("c", "אחרי בלבד")]);
    const lead = await insertLead(owner.id, org, { full_name: "בלי אימייל" });
    await drain();
    expect([await cf(lead, "b"), await cf(lead, "c")]).toEqual([null, "אחרי בלבד"]);
    expect((await runOf(bare, lead)).steps[0]).toEqual({ action: "branch", status: "ok", branch: "none" });
    await off(bare);
  });

  it("wait until a condition holds: held now, held later, or the otherwise section at the end of the wait", async () => {
    const auto = await rule("created", [
      { type: "wait", amount: 3, unit: "days", conditions: emailFilled },
      { type: "wait_else" },
      set("b", "לא הגיע"),
      { type: "wait_end" },
      set("c", "הגיע"),
    ]);
    const already = await insertLead(owner.id, org, { full_name: "כבר יש", email: "x@y.co" });
    const later = await insertLead(owner.id, org, { full_name: "יגיע" });
    const never = await insertLead(owner.id, org, { full_name: "לא יגיע" });
    await drain();
    expect([await cf(already, "c"), (await runOf(auto, already)).status]).toEqual(["הגיע", "success"]);
    expect((await runOf(auto, later)).status).toBe("waiting");
    // not held yet and the deadline far: checked again later
    await check(auto);
    expect((await waitsOf(auto, later))[0].ended_at).toBeNull();
    await own((q) => q("update public.leads set email = 'later@y.co' where id = $1", [later]));
    await check(auto);
    expect([await cf(later, "c"), await cf(later, "b"), (await runOf(auto, later)).status]).toEqual(["הגיע", null, "success"]);
    // the deadline passed without the condition: the otherwise section only, then the run ends
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '1 second', next_check_at = now() - interval '1 second' where automation_id = $1 and entity_id = $2", [auto, never]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect([await cf(never, "b"), await cf(never, "c")]).toEqual(["לא הגיע", null]);
    const run = await runOf(auto, never);
    expect(run.status).toBe("success");
    expect(run.steps.filter((s) => s.action === "wait").map((s) => s.held ?? s.kind)).toEqual(["until", false]);
    await off(auto);
  });

  it("the job is fair: at most the given number of waits per business in one pass", async () => {
    const auto = await rule("created", [{ type: "wait", amount: 5, unit: "minutes" }, { type: "create_note", body: "אחרי ההמתנה" }]);
    const a = await insertLead(owner.id, org, { full_name: "תור א" });
    const b = await insertLead(owner.id, org, { full_name: "תור ב" });
    await drain();
    expect(await wake(auto, 1)).toBe(1);
    expect(await wake(auto, 1)).toBe(1);
    expect([(await runOf(auto, a)).status, (await runOf(auto, b)).status]).toEqual(["success", "success"]);
    await off(auto);
  });

  it("a branch inside an otherwise section (a run without a session waits)", async () => {
    const auto = await rule("field_changed", [
      { type: "wait", amount: 1, unit: "hours", conditions: emailFilled },
      { type: "wait_else" },
      { type: "branch_if", conditions: phoneFilled },
      set("b", "טלפון בלי אימייל"),
      { type: "branch_end" },
      { type: "wait_end" },
      set("c", "יש אימייל"),
    ], { field: "cf:w" });
    const lead = await insertLead(owner.id, org, { full_name: "מקונן", phone: "0509998877" });
    await drain();
    await own((q) => q(`update public.leads set custom_fields = '{"$merge": {"w": "התחלה"}}' where id = $1`, [lead]));
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '1 second', next_check_at = now() - interval '1 second' where automation_id = $1", [auto]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
    expect([await cf(lead, "b"), await cf(lead, "c")]).toEqual(["טלפון בלי אימייל", null]);
    await off(auto);
  });

  it("a wait is never recorded in a run a person started: a button chaining into a waiting rule stops at the wait", async () => {
    const member = await addMember(org, owner.id, "member", "flow-member");
    // B is saved without a wait and A names it; a person may not then add a wait to B
    const b = await rule("field_changed", [set("c", "בלי מי שלחץ")], { field: "cf:w" });
    const a = await rule("manual", [{ type: "run_automation", automation_id: b }]);
    const waiting = JSON.stringify([{ type: "wait", amount: 5, unit: "minutes" }, set("c", "בלי מי שלחץ")]);
    expect(await pgError(own((q) => q("update public.automations set actions = $2 where id = $1", [b, waiting])))).toMatchObject({ hint: "automation:manual_wait" });
    // a server write can: the engine's rule stops it at run time
    await asAdmin((q) => q("update public.automations set actions = $2 where id = $1", [b, waiting]));
    // at save, a button rule may not name a rule that waits
    expect(
      await pgError(own((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'כפתור 2', 'lead', 'manual', $2)", [org, JSON.stringify([{ type: "run_automation", automation_id: b }])]))),
    ).toMatchObject({ hint: "automation:manual_wait" });
    const lead = await insertLead(member.id, org, { full_name: "ליד לחיצה" });
    await drain();
    const answer = await asUser(member.id, async (q) => (await one<{ a: Record<string, unknown> }>(q, "select public.run_manual_automation($1, $2, $3) as a", [org, a, lead])).a);
    // the press answers ok, with the warning that a rule it chained stopped at its wait
    expect(answer).toMatchObject({ ok: true, warning: "wait" });
    expect((await runOf(a, lead)).steps).toEqual([{ action: "run_automation", status: "ok", warning: "the automation to run stopped at a wait" }]);
    const run = await runOf(b, lead);
    expect(run.status).toBe("failed");
    expect(run.steps).toEqual([{ action: "wait", status: "error", error: "a wait does not run in a run a person started" }]);
    expect(await waitsOf(b, lead)).toEqual([]);
    expect(await cf(lead, "c")).toBeNull();
    // an admin's test run of a waiting rule stops the same way
    const now = await own(async (q) => (await one<{ a: { status: string } }>(q, "select public.run_automation_now($1, $2) as a", [b, lead])).a);
    expect(now.status).toBe("failed");
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_waits where automation_id = $1", [b]))).toBe(0);
    await off(a);
    await off(b);
  });

  it("a rule a button rule names, or that another rule names, keeps those links valid at save", async () => {
    const target = await rule("created", [set("c", "יעד")]);
    await off(target);
    const event = await rule("created", [{ type: "run_automation", automation_id: target }]);
    await off(event);
    // turned into a button rule while a rule that is not a button rule names it
    expect(await pgError(own((q) => q("update public.automations set trigger_type = 'manual', trigger_config = '{}' where id = $1", [target])))).toMatchObject({
      hint: "automation:run_manual",
    });
    // once nothing but button rules name it, it may become one
    await own((q) => q("update public.automations set actions = $2 where id = $1", [event, JSON.stringify([set("c", "בלי שרשור")])]));
    expect(await own(async (q) => (await q("update public.automations set trigger_type = 'manual', trigger_config = '{}' where id = $1", [target])).rowCount)).toBe(1);
  });

  it("dormant backfill: a rule that waits is refused up front, nothing runs", async () => {
    const dormant = await own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'רדומים ממתין', 'contact', 'customer_dormant', $2) returning id",
          [org, JSON.stringify([{ type: "wait", amount: 1, unit: "days" }, { type: "create_note", body: "אחרי" }])],
        )
      ).id,
    );
    const answer = await own(async (q) => (await one<{ a: Record<string, unknown> }>(q, "select public.run_dormant_backfill($1, $2) as a", [org, dormant])).a);
    expect(answer).toEqual({ ok: false, reason: "wait" });
    expect(await asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1", [dormant]))).toBe(0);
    await off(dormant);
  });

  it("every writer can write a rule: the step constraint is executable by service_role, and judges a server's steps too", async () => {
    const auto = await rule("created", [set("c", "שרת")]);
    await off(auto);
    expect(await asService(async (q) => (await q("update public.automations set name = 'שם מהשרת' where id = $1", [auto])).rowCount)).toBe(1);
    // a stray marker never lets more than 10 plain steps in
    const notes = Array.from({ length: 11 }, (_, i) => ({ type: "create_note", body: `הערה ${i}` }));
    expect(
      await pgError(asAdmin((q) => q("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'סמן תועה', 'lead', 'created', $2)", [org, JSON.stringify([...notes, { type: "branch_end" }])]))),
    ).toMatchObject({ code: "23514" });
  });

  it("a resumed wait checks the flags of the trigger it started with, and runs with that trigger", async () => {
    // a payment_received rule waiting; payments leave the plan: the wait ends
    const contact = await own(async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח ממתין') returning id", [org])).id);
    const paid = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, 'תשלום ממתין', 'contact', 'payment_received', $2) returning id", [org, JSON.stringify([{ type: "wait", amount: 5, unit: "minutes" }, { type: "create_note", body: "אחרי" }])])).id,
    );
    await asAdmin((q) => q("select app.execute_automation(a, $2, 'test:' || gen_random_uuid()) from public.automations a where a.id = $1", [paid, contact]));
    expect(await asAdmin(async (q) => (await one<{ t: string }>(q, "select trigger_type as t from app.automation_waits where automation_id = $1", [paid])).t)).toBe("payment_received");
    const payments = (on: boolean) =>
      asAdmin((q) =>
        q(
          on
            ? "update public.subscriptions set feature_overrides = feature_overrides - 'payments' where organization_id = $1"
            : "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"payments\": false}' where organization_id = $1",
          [org],
        ),
      );
    await payments(false);
    try {
      await wake(paid);
      expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select end_reason as r from app.automation_waits where automation_id = $1", [paid])).r)).toBe("feature_off");
      // a rule whose trigger changed while waiting resumes with the trigger it started with
      const auto = await rule("created", [{ type: "wait", amount: 5, unit: "minutes" }, set("c", "לפי הטריגר שהתחיל")]);
      const lead = await insertLead(owner.id, org, { full_name: "ליד טריגר" });
      await drain();
      await asAdmin((q) => q("update public.automations set trigger_type = 'payment_received' where id = $1", [auto]));
      await wake(auto);
      expect(await cf(lead, "c")).toBe("לפי הטריגר שהתחיל");
      await off(auto);
    } finally {
      await payments(true);
      await off(paid);
    }
  });

  it("the job takes waits whose time came before condition checks", async () => {
    const until = await rule("created", [{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_end" }, set("c", "תנאי")]);
    const timed = await rule("created", [{ type: "wait", amount: 5, unit: "minutes" }, set("b", "זמן")]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד סדר" });
    await drain();
    // the condition check is due longer ago than the fixed wait
    await asAdmin((q) => q("update app.automation_waits set next_check_at = now() - interval '1 hour' where automation_id = $1", [until]));
    await asAdmin((q) => q("update app.automation_waits set resume_at = now() - interval '1 minute' where automation_id = $1", [timed]));
    expect(await asAdmin(async (q) => (await one<{ c: number }>(q, "select app.resume_automation_waits(100, 1) as c")).c)).toBe(1);
    expect((await runOf(timed, lead)).status).toBe("success");
    expect(await asAdmin(async (q) => (await one<{ c: number }>(q, "select checks as c from app.automation_waits where automation_id = $1", [until])).c)).toBe(0);
    await off(until);
    await off(timed);
  });
});
