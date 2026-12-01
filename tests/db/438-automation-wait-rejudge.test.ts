import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * AUT-10 follow-up (owner's answer (596) ב, review RVW-149): after every wait, before the remaining steps run, the run
 * judges again that the record is live (not in the bin: 'record_gone'; a lead not converted and not disqualified:
 * 'record_closed') and the rule's own conditions ('conditions'), only when a step is left to run.
 */
describe("a run judges the record and the rule's conditions again after a wait (596 ב)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (actions: unknown[], conditions: unknown[] = [], trigger = "created", config: Record<string, unknown> = {}, entity = "lead") =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, $7, $3, $4, $5, $6) returning id",
          [org, `המתנה ${++n}`, trigger, JSON.stringify(config), JSON.stringify(conditions), JSON.stringify(actions), entity],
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
  const reasons = (auto: string, lead: string) =>
    asAdmin(async (q) =>
      (await q<{ end_reason: string | null }>("select end_reason from app.automation_waits where automation_id = $1 and entity_id = $2 order by created_at", [auto, lead])).rows.map(
        (r) => r.end_reason,
      ),
    );
  const wake = async (auto: string) => {
    await asAdmin((q) =>
      q("update app.automation_waits set resume_at = least(resume_at, now() - interval '1 second'), next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]),
    );
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const check = async (auto: string) => {
    await asAdmin((q) => q("update app.automation_waits set next_check_at = now() - interval '1 second' where automation_id = $1 and ended_at is null", [auto]));
    await asAdmin((q) => q("select app.resume_automation_waits(100, 1000)"));
  };
  const set = (key: string, value: string) => ({ type: "set_field", field: `cf:${key}`, value });
  const timeWait = [{ type: "wait", amount: 10, unit: "minutes" }, set("c", "אחרי")];
  const phoneFilled = [{ field: "phone", op: "not_empty" }];
  const emailFilled = [{ field: "email", op: "not_empty" }];
  const stoppedBy = async (auto: string, lead: string, reason: string, error: string) => {
    const run = await runOf(auto, lead);
    expect(run.status).toBe("stopped");
    expect(run.steps.at(-1)).toEqual({ action: "wait", status: "error", error });
    expect(await reasons(auto, lead)).toEqual([reason]);
    expect(await cf(lead, "c")).toBeNull();
  };
  const closedText = "the lead was converted or marked not relevant";
  const goneText = "the record no longer exists";
  const disqualified = () =>
    asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and kind = 'disqualified' limit 1", [org])).id);

  beforeAll(async () => {
    owner = await createUser("rejudge-owner");
    org = await createOrg(owner.id, "עסק השיפוט מחדש");
    await own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'c', 'c', 'text')", [org]));
  });

  it("a time wait: the rule's condition still holds, the steps run", async () => {
    const auto = await rule(timeWait, phoneFilled);
    const lead = await insertLead(owner.id, org, { full_name: "ליד תקין", phone: "0501234567" });
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await wake(auto);
    expect((await runOf(auto, lead)).status).toBe("success");
    expect(await cf(lead, "c")).toBe("אחרי");
    expect(await reasons(auto, lead)).toEqual(["resumed"]);
    await off(auto);
  });

  it("a time wait: the rule's condition no longer holds, the run stops and no step runs", async () => {
    const auto = await rule(timeWait, phoneFilled);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בלי טלפון אחרי", phone: "0501234568" });
    await drain();
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [lead]));
    await wake(auto);
    await stoppedBy(auto, lead, "conditions", "the conditions of the automation no longer hold");
    // a stopped run tells no one it failed
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where entity_id = $1 and type = 'automation_failed'", [auto]))).toBe(0);
    await off(auto);
  });

  it("a lead converted during the wait: stopped", async () => {
    const auto = await rule(timeWait);
    const lead = await insertLead(owner.id, org, { full_name: "ליד שהומר" });
    await drain();
    await own((q) => q("select public.convert_lead($1)", [lead]));
    await wake(auto);
    // the lead still exists: its own reason, never "the record no longer exists"
    await stoppedBy(auto, lead, "record_closed", closedText);
    await off(auto);
  });

  it("a lead moved to a disqualified status during the wait: stopped", async () => {
    const auto = await rule(timeWait);
    const lead = await insertLead(owner.id, org, { full_name: "ליד לא רלוונטי" });
    await drain();
    await asAdmin(async (q) => q("update public.leads set status_id = $2 where id = $1", [lead, await disqualified()]));
    await wake(auto);
    await stoppedBy(auto, lead, "record_closed", closedText);
    await off(auto);
  });

  it("a record in the bin: stopped", async () => {
    const auto = await rule(timeWait);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בסל" });
    await drain();
    await own((q) => q("update public.leads set deleted_at = now() where id = $1", [lead]));
    await wake(auto);
    await stoppedBy(auto, lead, "record_gone", "the record no longer exists");
    await off(auto);
  });

  it("wait until: its own condition holds but the rule's no longer does, stopped", async () => {
    const auto = await rule([{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_end" }, set("c", "אחרי")], phoneFilled);
    const lead = await insertLead(owner.id, org, { full_name: "ליד עד", phone: "0501234569" });
    await drain();
    // not held yet: checked again later, nothing judged beyond its own condition
    await check(auto);
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await asAdmin((q) => q("update public.leads set email = 'until@x.co', phone = null where id = $1", [lead]));
    await check(auto);
    await stoppedBy(auto, lead, "conditions", "the conditions of the automation no longer hold");
    await off(auto);
  });

  it("a rule without conditions on a live record runs on", async () => {
    const auto = await rule(timeWait);
    const lead = await insertLead(owner.id, org, { full_name: "ליד רגיל" });
    await drain();
    await wake(auto);
    expect((await runOf(auto, lead)).status).toBe("success");
    expect(await cf(lead, "c")).toBe("אחרי");
    await off(auto);
  });

  it("owner (597) ב: a rule that starts when a lead becomes disqualified goes on after its wait (test 439 holds the rest)", async () => {
    const disq = await disqualified();
    const auto = await rule(timeWait, [], "field_changed", { field: "status_id", to: disq });
    const lead = await insertLead(owner.id, org, { full_name: "ליד שנפסל" });
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [lead, disq]));
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await wake(auto);
    expect((await runOf(auto, lead)).status).toBe("success");
    expect(await reasons(auto, lead)).toEqual(["resumed"]);
    expect(await cf(lead, "c")).toBe("אחרי");
    await off(auto);
  });

  it("wait until: the rule's condition fails but the wait's own is not met yet: checked again later, nothing judged", async () => {
    const auto = await rule([{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_end" }, set("c", "אחרי")], phoneFilled);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בהמתנה", phone: "0501234570" });
    await drain();
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [lead]));
    await check(auto);
    expect((await runOf(auto, lead)).status).toBe("waiting");
    expect(await reasons(auto, lead)).toEqual([null]);
    expect(await asAdmin(async (q) => (await one<{ checks: number }>(q, "select checks from app.automation_waits where automation_id = $1 and entity_id = $2", [auto, lead])).checks)).toBe(1);
    await off(auto);
  });

  it("wait until: the deadline passed without its condition, the otherwise section would run, the rule's condition fails: stopped", async () => {
    const auto = await rule(
      [{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_else" }, set("c", "לא הגיע"), { type: "wait_end" }, set("c", "אחרי")],
      phoneFilled,
    );
    const lead = await insertLead(owner.id, org, { full_name: "ליד אחרת", phone: "0501234571" });
    await drain();
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [lead]));
    await wake(auto);
    await stoppedBy(auto, lead, "conditions", "the conditions of the automation no longer hold");
    await off(auto);
  });

  it("wait until: the deadline passed without its condition and there is no otherwise section: nothing is judged, the run ends as before", async () => {
    const auto = await rule([{ type: "wait", amount: 2, unit: "hours", conditions: emailFilled }, { type: "wait_end" }, set("c", "אחרי")], phoneFilled);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בלי אחרת", phone: "0501234572" });
    await drain();
    // the rule's condition fails and the lead is closed too: neither is judged, since no step is left to run
    await asAdmin(async (q) => q("update public.leads set phone = null, status_id = $2 where id = $1", [lead, await disqualified()]));
    await wake(auto);
    const run = await runOf(auto, lead);
    expect(run.status).toBe("success");
    expect(run.steps.at(-1)).toEqual({ action: "wait", status: "ok", held: false });
    expect(await reasons(auto, lead)).toEqual(["resumed"]);
    expect(await cf(lead, "c")).toBeNull();
    await off(auto);
  });

  it("a deal in the bin during the wait: stopped, the record no longer exists", async () => {
    const auto = await rule([{ type: "wait", amount: 10, unit: "minutes" }, { type: "create_note", body: "אחרי ההמתנה" }], [], "created", {}, "deal");
    const deal = await own(async (q) => {
      const p = await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 limit 1", [org]);
      const st = await one<{ id: string }>(q, "select id from public.stages where organization_id = $1 and pipeline_id = $2 and kind = 'open' order by position limit 1", [org, p.id]);
      return (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה בהמתנה', $2, $3) returning id", [org, p.id, st.id])).id;
    });
    await drain();
    expect((await runOf(auto, deal)).status).toBe("waiting");
    await own((q) => q("update public.deals set deleted_at = now() where id = $1", [deal]));
    await wake(auto);
    const run = await runOf(auto, deal);
    expect(run.status).toBe("stopped");
    expect(run.steps.at(-1)).toEqual({ action: "wait", status: "error", error: goneText });
    expect(await reasons(auto, deal)).toEqual(["record_gone"]);
    expect(await asAdmin((q) => count(q, "select 1 from public.activities where deal_id = $1 and body = 'אחרי ההמתנה'", [deal]))).toBe(0);
    await off(auto);
  });
});
