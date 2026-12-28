import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * AUT-11 (owner's answers (597) ב and (598) ב): after a wait, a disqualified lead goes on when the rule starts from a
 * disqualification or its conditions require a disqualified status (a converted lead always stops), and the rule's
 * conditions are judged again without their working-hours and weekday items.
 */
describe("after a wait: disqualified leads of a disqualification rule go on, time conditions are not judged again (597 ב, 598 ב)", () => {
  let owner: U;
  let org: string;
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const own = <T>(fn: (q: Query) => Promise<T>) => asUser(owner.id, fn);
  const rule = (actions: unknown[], conditions: unknown[] = [], trigger = "created", config: Record<string, unknown> = {}) =>
    own(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions) values ($1, $2, 'lead', $3, $4, $5, $6) returning id",
          [org, `המתנה ${++n}`, trigger, JSON.stringify(config), JSON.stringify(conditions), JSON.stringify(actions)],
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
  const timeWait = [{ type: "wait", amount: 10, unit: "minutes" }, { type: "set_field", field: "cf:c", value: "אחרי" }];
  const phoneFilled = { field: "phone", op: "not_empty" };
  const statusOf = (kind: string) =>
    asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and kind = $2 limit 1", [org, kind])).id);
  const setStatus = (lead: string, status: string) => asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [lead, status]));
  const goesOn = async (auto: string, lead: string) => {
    const run = await runOf(auto, lead);
    expect(run.status).toBe("success");
    expect(await cf(lead)).toBe("אחרי");
    expect(await reasons(auto, lead)).toEqual(["resumed"]);
  };
  const stopped = async (auto: string, lead: string, reason: string, error: string) => {
    const run = await runOf(auto, lead);
    expect(run.status).toBe("stopped");
    expect(run.steps.at(-1)).toEqual({ action: "wait", status: "error", error });
    expect(await reasons(auto, lead)).toEqual([reason]);
    expect(await cf(lead)).toBeNull();
  };
  const closedText = "the lead was converted or marked not relevant";
  const conditionsText = "the conditions of the automation no longer hold";
  const setCalendar = (hours: Record<string, unknown> | null) =>
    own((q) =>
      q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions, working_hours)
         values ($1, '{}', false, false, '{}', $2)
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false,
           rest_occasions = '{}', working_hours = excluded.working_hours`,
        [org, hours === null ? null : JSON.stringify(hours)],
      ),
    );
  const today = () =>
    asAdmin(async (q) => (await one<{ d: number }>(q, "select extract(dow from now() at time zone o.timezone)::int as d from public.organizations o where o.id = $1", [org])).d);
  const allDay = (days: number[]) => Object.fromEntries(days.map((d) => [DAYS[d], [{ start: "00:00", end: "23:59" }]]));
  const matches = (lead: string, conditions: unknown[]) =>
    asAdmin(
      async (q) =>
        (
          await one<{ r: boolean }>(
            q,
            "select app.automation_conditions_match(app.automation_record('lead', $1, $2), $3::jsonb) as r",
            [org, lead, JSON.stringify(conditions)],
          )
        ).r,
    );

  beforeAll(async () => {
    owner = await createUser("untimed-owner");
    org = await createOrg(owner.id, "עסק הפסולים והשעות");
    await own((q) => q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'c', 'c', 'text')", [org]));
    await asAdmin((q) => q("update public.profiles set working_hours = null, timezone = null where id = $1", [owner.id]));
    await setCalendar(null);
  });

  it("(597) a rule that starts when a lead becomes disqualified goes on after its wait", async () => {
    const disq = await statusOf("disqualified");
    const auto = await rule(timeWait, [], "field_changed", { field: "status_id", to: disq });
    const lead = await insertLead(owner.id, org, { full_name: "ליד שנפסל וממשיך" });
    await setStatus(lead, disq);
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await wake(auto);
    await goesOn(auto, lead);
    await off(auto);
  });

  it("(597) a rule whose conditions require a disqualified status goes on after its wait", async () => {
    const disq = await statusOf("disqualified");
    const auto = await rule(timeWait, [{ field: "status_id", op: "eq", value: disq }], "field_changed", { field: "status_id" });
    const lead = await insertLead(owner.id, org, { full_name: "ליד בתנאי פסול" });
    await setStatus(lead, disq);
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await wake(auto);
    await goesOn(auto, lead);
    await off(auto);
  });

  it("(597) only the clear cases count: a plain rule, or a condition that does not require the status, still stops", async () => {
    const disq = await statusOf("disqualified");
    const plain = await rule(timeWait);
    const notRequired = await rule(timeWait, [{ field: "status_id", op: "neq", value: disq }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד שנפסל בהמתנה" });
    await drain();
    await setStatus(lead, disq);
    await wake(plain);
    await stopped(plain, lead, "record_closed", closedText);
    await wake(notRequired);
    await stopped(notRequired, lead, "record_closed", closedText);
    await off(plain);
    await off(notRequired);
    // the helper, case by case
    const keeps = (trigger: string, config: unknown, conditions: unknown) =>
      asAdmin(
        async (q) =>
          (
            await one<{ r: boolean }>(q, "select app.automation_wait_keeps_disqualified($1, $2, $3::jsonb, $4::jsonb) as r", [
              org,
              trigger,
              JSON.stringify(config),
              JSON.stringify(conditions),
            ])
          ).r,
      );
    const open = await statusOf("open");
    expect(await keeps("field_changed", { field: "status_id", to: disq }, [])).toBe(true);
    expect(await keeps("field_changed", { field: "status_id", to: open }, [])).toBe(false);
    expect(await keeps("field_changed", { field: "status_id" }, [])).toBe(false);
    expect(await keeps("created", {}, [{ field: "status_id", op: "eq", value: disq }])).toBe(true);
    expect(await keeps("created", {}, [{ any: [{ field: "status_id", op: "eq", value: disq }, { field: "status_id", op: "eq", value: disq }] }])).toBe(true);
    expect(await keeps("created", {}, [{ any: [{ field: "status_id", op: "eq", value: disq }, phoneFilled] }])).toBe(false);
    expect(await keeps("created", {}, [{ field: "status_id", op: "eq", value: open }])).toBe(false);
    expect(await keeps("created", {}, [{ field: "status_id", op: "eq", value: disq, on: "lead" }])).toBe(false);
    expect(await keeps("created", {}, [{ field: "status_id", op: "eq", value: "not-a-uuid" }])).toBe(false);
  });

  it("(597) a converted lead always stops, also under the exception", async () => {
    const disq = await statusOf("disqualified");
    const auto = await rule(timeWait, [], "field_changed", { field: "status_id", to: disq });
    const lead = await insertLead(owner.id, org, { full_name: "ליד שנפסל והומר" });
    await setStatus(lead, disq);
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await asAdmin((q) => q("update public.leads set converted_at = now() where id = $1", [lead]));
    await wake(auto);
    await stopped(auto, lead, "record_closed", closedText);
    await off(auto);
  });

  it("(597) a disqualified status of ANOTHER business never keeps the wait going", async () => {
    const disq = await statusOf("disqualified");
    const stranger = await createUser("untimed-stranger");
    const otherOrg = await createOrg(stranger.id, "עסק זר");
    const foreignDisq = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and kind = 'disqualified' limit 1", [otherOrg])).id,
    );
    expect(foreignDisq).not.toBe(disq);
    const keeps = (trigger: string, config: unknown, conditions: unknown) =>
      asAdmin(
        async (q) =>
          (
            await one<{ r: boolean }>(q, "select app.automation_wait_keeps_disqualified($1, $2, $3::jsonb, $4::jsonb) as r", [
              org,
              trigger,
              JSON.stringify(config),
              JSON.stringify(conditions),
            ])
          ).r,
      );
    // the other business's status is judged as no disqualified status of this business at all
    expect(await keeps("field_changed", { field: "status_id", to: foreignDisq }, [])).toBe(false);
    expect(await keeps("created", {}, [{ field: "status_id", op: "eq", value: foreignDisq }])).toBe(false);
    expect(await keeps("created", {}, [{ any: [{ field: "status_id", op: "eq", value: disq }, { field: "status_id", op: "eq", value: foreignDisq }] }])).toBe(false);
    // end to end: an "or" group that holds through this business's status but also names the other business's one does
    // not require a disqualified status, so the disqualified lead stops after the wait
    const auto = await rule(timeWait, [], "field_changed", { field: "status_id" });
    await asAdmin((q) =>
      q("update public.automations set conditions = $2 where id = $1", [
        auto,
        JSON.stringify([{ any: [{ field: "status_id", op: "eq", value: disq }, { field: "status_id", op: "eq", value: foreignDisq }] }]),
      ]),
    );
    const lead = await insertLead(owner.id, org, { full_name: "ליד עם סטטוס זר בתנאי" });
    await setStatus(lead, disq);
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await wake(auto);
    await stopped(auto, lead, "record_closed", closedText);
    await off(auto);
  });

  it("(597) an until-wait whose condition never holds: the otherwise section runs for a disqualification rule, then the run ends", async () => {
    const disq = await statusOf("disqualified");
    await own((q) =>
      q("insert into public.field_definitions (organization_id, object_type, key, label, field_type) values ($1, 'lead', 'b', 'b', 'text') on conflict do nothing", [org]),
    );
    const auto = await rule(
      [
        { type: "wait", amount: 2, unit: "hours", conditions: [{ field: "email", op: "not_empty" }] },
        { type: "wait_else" },
        { type: "set_field", field: "cf:b", value: "לא הגיע" },
        { type: "wait_end" },
        { type: "set_field", field: "cf:c", value: "אחרי" },
      ],
      [],
      "field_changed",
      { field: "status_id", to: disq },
    );
    const lead = await insertLead(owner.id, org, { full_name: "ליד שנפסל ומחכה לאימייל" });
    await setStatus(lead, disq);
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    // the deadline passes without an email: the otherwise section only, then the run ends (the disqualified lead is not
    // stopped: the rule starts from the disqualification)
    await wake(auto);
    const run = await runOf(auto, lead);
    expect(run.status).toBe("success");
    expect(run.steps.filter((x) => x.action === "wait").map((x) => x.held ?? x.kind)).toEqual(["until", false]);
    const b = await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'b' as v from public.leads where id = $1", [lead])).v);
    expect([b, await cf(lead)]).toEqual(["לא הגיע", null]);
    expect(await reasons(auto, lead)).toEqual(["resumed"]);
    // the same wait in a plain rule stops the disqualified lead before the otherwise section
    const plain = await rule([
      { type: "wait", amount: 2, unit: "hours", conditions: [{ field: "email", op: "not_empty" }] },
      { type: "wait_else" },
      { type: "set_field", field: "cf:b", value: "לא הגיע" },
      { type: "wait_end" },
    ]);
    const lead2 = await insertLead(owner.id, org, { full_name: "ליד רגיל שנפסל" });
    await drain();
    await setStatus(lead2, disq);
    await wake(plain);
    const run2 = await runOf(plain, lead2);
    expect(run2.status).toBe("stopped");
    expect(await reasons(plain, lead2)).toEqual(["record_closed"]);
    const b2 = await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select custom_fields ->> 'b' as v from public.leads where id = $1", [lead2])).v);
    expect(b2).toBeNull();
    await off(auto);
    await off(plain);
  });

  it("(598) a working-hours condition is not judged again: the wait ends out of hours and the run goes on", async () => {
    await setCalendar(null);
    const auto = await rule(timeWait, [{ kind: "hours", value: "in" }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בשעות", owner_id: owner.id });
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    // the business now works only on another day: out of hours at the wake
    await setCalendar(allDay([((await today()) + 3) % 7]));
    expect(await matches(lead, [{ kind: "hours", value: "in" }])).toBe(false);
    await wake(auto);
    await goesOn(auto, lead);
    await setCalendar(null);
    await off(auto);
  });

  it("(598) a weekday condition, alone or inside an \"or\" group, is not judged again", async () => {
    const d = await today();
    const other = (d + 3) % 7;
    const alone = await rule(timeWait, [{ kind: "weekday", days: [d] }]);
    const group = await rule(timeWait, [{ any: [{ kind: "weekday", days: [d] }, phoneFilled] }]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד ביום", phone: "0501234580" });
    await drain();
    expect([(await runOf(alone, lead)).status, (await runOf(group, lead)).status]).toEqual(["waiting", "waiting"]);
    // the rules now name another day, and the group's other item fails too
    await asAdmin((q) => q("update public.automations set conditions = $2 where id = $1", [alone, JSON.stringify([{ kind: "weekday", days: [other] }])]));
    await asAdmin((q) => q("update public.automations set conditions = $2 where id = $1", [group, JSON.stringify([{ any: [{ kind: "weekday", days: [other] }, phoneFilled] }])]));
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [lead]));
    await wake(alone);
    expect((await runOf(alone, lead)).status).toBe("success");
    await wake(group);
    expect((await runOf(group, lead)).status).toBe("success");
    expect(await reasons(group, lead)).toEqual(["resumed"]);
    await off(alone);
    await off(group);
  });

  it("(598) any other condition still stops the run, a time item beside it or not", async () => {
    const auto = await rule(timeWait, [{ kind: "hours", value: "in" }, phoneFilled]);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בלי טלפון", phone: "0501234581", owner_id: owner.id });
    await drain();
    expect((await runOf(auto, lead)).status).toBe("waiting");
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [lead]));
    await wake(auto);
    await stopped(auto, lead, "conditions", conditionsText);
    await off(auto);
  });

  it("(598) the untimed copy of the conditions, and AUT-05 elsewhere still judges time items", async () => {
    const untimed = (c: unknown) =>
      asAdmin(async (q) => (await one<{ r: unknown }>(q, "select app.automation_conditions_untimed($1::jsonb) as r", [JSON.stringify(c)])).r);
    expect(
      await untimed([
        { kind: "hours", value: "in" },
        phoneFilled,
        { kind: "weekday", days: [1] },
        { any: [{ kind: "weekday", days: [2] }, phoneFilled] },
        { any: [phoneFilled, { field: "email", op: "not_empty" }] },
      ]),
    ).toEqual([phoneFilled, { any: [phoneFilled, { field: "email", op: "not_empty" }] }]);
    expect(await untimed([{ kind: "hours", value: "out" }])).toEqual([]);
    expect(await untimed([])).toEqual([]);
    expect(await untimed(null)).toBeNull();
    const d = await today();
    const lead = await insertLead(owner.id, org, { full_name: "ליד בדיקה" });
    expect(await matches(lead, [{ kind: "weekday", days: [(d + 3) % 7] }])).toBe(false);
  });
});
