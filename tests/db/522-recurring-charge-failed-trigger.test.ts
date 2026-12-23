import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, count, createOrg, createUser, type Query } from "./helpers";

afterAll(closePool);

type Ev = { id: string; entity_type: string; entity_id: string; payload: Record<string, unknown> };

/**
 * AUT-04 follow-up (migration recurring_charge_failed_trigger): trigger type recurring_charge_failed. An automatic charge of a
 * recurring billing that moves into `failed` (the provider declined it) writes one outbox event per linked record (the
 * billing's deal and its contact, else the deal's contact); a rule on the deal or the contact runs once per charge, only while
 * the plan holds recurring_billing, recurring_auto_charge and payments; a paid or cancelled charge starts nothing. AUT-06's
 * facts are the charge id; a retry holds only while the charge is failed and its cycle not settled.
 */
describe("recurring charge failed trigger", () => {
  let owner: { id: string };
  let org: string;
  let pipelineId: string, stageId: string;
  let n = 0;
  const FLAGS = { recurring_billing: true, recurring_auto_charge: true, payments: true, sms: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const insert = (sql: string, params: unknown[]) => asUser(owner.id, async (q) => (await one<{ id: string }>(q, sql, params)).id);
  const setFlags = (flags: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(flags)]));
  const newContact = () => insert("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, `לקוח ${++n}`, owner.id]);
  const newCompany = () => insert("insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, `חברה ${++n}`, owner.id]);
  const newDeal = (contact: string | null, company: string | null) =>
    insert(
      "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id, company_id) values ($1, $2, $3, $4, $5, $6, $7) returning id",
      [org, `עסקה ${++n}`, pipelineId, stageId, owner.id, contact, company],
    );
  const rule = (entity: string, trigger = "recurring_charge_failed", actions: unknown[] = [{ type: "notify", to: "owner", title: `חיוב נכשל ${n}` }]) =>
    insert("insert into public.automations (organization_id, name, entity_type, trigger_type, actions) values ($1, $2, $3, $4, $5) returning id", [
      org,
      `כלל ${++n}`,
      entity,
      trigger,
      JSON.stringify(actions),
    ]);
  /** a billing, one due cycle and one pending automatic charge of it (as the worker's path made them) */
  const charge = (links: { contact: string | null; deal: string | null; company?: string }) =>
    asAdmin(async (q) => {
      const billing = (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billings (organization_id, contact_id, company_id, deal_id, name, cycle, start_date, billing_day, prices_include_vat) values ($1, $2, $3, $4, 'מנוי', 'monthly', current_date, 5, true) returning id",
          [org, links.contact, links.company ?? null, links.deal],
        )
      ).id;
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      const cycle = (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_billing_cycles (organization_id, billing_id, cycle_on, period_end, net_agorot, vat_agorot, total_agorot) values ($1, $2, current_date, current_date + 30, 10000, 0, 10000) returning id",
          [org, billing],
        )
      ).id;
      await q("select set_config('app.recurring_billing_server', '', true)");
      const id = (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) values ($1, $2, $3, 1, 10000, 'fake', current_date) returning id",
          [org, billing, cycle],
        )
      ).id;
      return { id, cycle, billing };
    });
  /** a later try of the same cycle (SUB-08's retries are attempts 2..4) */
  const retry = (c: { cycle: string; billing: string }, attempt: number) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.recurring_charges (organization_id, billing_id, cycle_id, attempt, amount_agorot, provider, run_on) values ($1, $2, $3, $4, 10000, 'fake', current_date) returning id",
          [org, c.billing, c.cycle, attempt],
        )
      ).id,
    );
  /** SUB-08's handling of a failed try (app.recurring_charge_failure stamps failure_handled_at first) */
  const handle = (id: string) => asAdmin((q) => q("select app.recurring_charge_failure($1, null)", [id]));
  const end = (id: string, status: string) =>
    asAdmin((q) => q("update public.recurring_charges set status = $2, finished_at = now() where id = $1", [id, status]));
  /** the worker's path: app.recurring_charge_end moves a pending charge (the provider declined it) */
  const decline = (id: string) =>
    asAdmin((q) => q("select app.recurring_charge_end(r, 'failed', 'card_declined') from public.recurring_charges r where r.id = $1", [id]));
  const settle = (cycle: string) =>
    asAdmin(async (q) => {
      await q("select set_config('app.recurring_billing_server', $1, true)", [org]);
      await q("update public.recurring_billing_cycles set status = 'skipped' where id = $1", [cycle]);
    });
  const closeNotCharged = (id: string) =>
    asUser(owner.id, (q) => q("select public.recurring_charge_close($1, $2, 'not_charged')", [org, id]));
  const events = (chargeId: string, type = "recurring_charge_failed") =>
    asAdmin(
      async (q) =>
        (
          await q<Ev>(
            "select id::text, entity_type, entity_id, payload from public.outbox_events where event_type = $2 and payload ->> 'charge_id' = $1 order by id",
            [chargeId, type],
          )
        ).rows,
    );
  const process = async (chargeId: string) => {
    for (let i = 0; i < 50; i += 1) {
      await asAdmin((q) => q("select app.process_outbox(5000)"));
      const left = await asAdmin((q) =>
        count(q, "select 1 from public.outbox_events where event_type like 'recurring_charge_failed%' and payload ->> 'charge_id' = $1 and processed_at is null", [chargeId]),
      );
      if (left === 0) return;
      await asAdmin((q) => q("select pg_sleep(0.1)"));
    }
    throw new Error("events were not processed");
  };
  const runsOf = (auto: string, record: string) => asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, record]));

  beforeAll(async () => {
    owner = await createUser("rcf-owner");
    org = await createOrg(owner.id, "עסק החיובים שנכשלו");
    await setFlags(FLAGS);
    const p = await asUser(owner.id, (q) =>
      one<{ pipeline: string; stage: string }>(
        q,
        "select p.id as pipeline, s.id as stage from public.pipelines p join public.stages s on s.pipeline_id = p.id where p.organization_id = $1 and s.kind = 'open' order by p.created_at, s.position limit 1",
        [org],
      ),
    );
    pipelineId = p.pipeline;
    stageId = p.stage;
  });

  it("a declined charge starts the deal's and the contact's rules once; a paid charge starts nothing", async () => {
    const contact = await newContact();
    const company = await newCompany();
    const deal = await newDeal(contact, company);
    const onDeal = await rule("deal");
    const onContact = await rule("contact");
    const failed = await charge({ contact: null, company, deal });
    // the provider declined it: the worker's own path, the cycle still due
    await decline(failed.id);
    const evs = await events(failed.id);
    // a company billing with no contact of its own: the deal's contact
    expect(evs.map((e) => e.entity_type).sort()).toEqual(["contact", "deal"]);
    expect(evs.find((e) => e.entity_type === "contact")?.entity_id).toBe(contact);
    expect(evs[0].payload).toMatchObject({ charge_id: failed.id, attempt: 1, amount_agorot: 10000, source: "provider" });
    expect(Object.keys(evs[0].payload).sort()).toEqual(["amount_agorot", "attempt", "billing_id", "charge_id", "cycle_id", "source"]);
    await process(failed.id);
    expect(await runsOf(onDeal, deal)).toBe(1);
    expect(await runsOf(onContact, contact)).toBe(1);
    // the status written again (e.g. finished_at moves) never makes a second event
    await end(failed.id, "failed");
    expect(await events(failed.id)).toHaveLength(2);
    // (836) ד: a later declined try of the same cycle starts nothing
    const second = await retry(failed, 2);
    await decline(second);
    expect(await events(second)).toHaveLength(0);

    const paid = await charge({ contact, deal: null });
    await end(paid.id, "paid");
    expect(await events(paid.id)).toHaveLength(0);
    // our side's failures end cancelled or unrecorded: no event
    const ours = await charge({ contact, deal: null });
    await end(ours.id, "cancelled");
    const unknown = await charge({ contact, deal: null });
    await end(unknown.id, "unrecorded");
    expect(await events(ours.id)).toHaveLength(0);
    expect(await events(unknown.id)).toHaveLength(0);
  });

  it("an owner's not-charged close fires with source closed, never once the cycle is settled", async () => {
    const contact = await newContact();
    const due = await charge({ contact, deal: null });
    await end(due.id, "unrecorded");
    await closeNotCharged(due.id);
    const evs = await events(due.id);
    expect(evs).toHaveLength(1);
    expect(evs[0].payload).toMatchObject({ charge_id: due.id, source: "closed" });

    // the cycle was collected otherwise (skipped here) before the late hand close: nothing
    const late = await charge({ contact, deal: null });
    await end(late.id, "unrecorded");
    await settle(late.cycle);
    await closeNotCharged(late.id);
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.recurring_charges where id = $1", [late.id])).s)).toBe("failed");
    expect(await events(late.id)).toHaveLength(0);
    // and a decline on a settled cycle (a race with a hand collection) tells nobody either
    const raced = await charge({ contact, deal: null });
    await settle(raced.cycle);
    await decline(raced.id);
    expect(await events(raced.id)).toHaveLength(0);
  });

  it("(836) ד: the cycle's last try declined starts recurring_charge_failed_final once per cycle; never a try that opened a retry or a settled cycle", async () => {
    const company = await newCompany();
    const contact = await newContact();
    const deal = await newDeal(contact, company);
    const onDeal = await rule("deal", "recurring_charge_failed_final");
    const finals = (cycle: string) =>
      asAdmin((q) => count(q, "select 1 from public.outbox_events where event_type = 'recurring_charge_failed_final' and payload ->> 'cycle_id' = $1", [cycle]));

    // the normal path: try 1 failed and its handling sees try 2 waiting (opened): nothing
    const first = await charge({ contact: null, company, deal });
    await decline(first.id);
    const second = await retry(first, 2);
    await handle(first.id);
    expect(await finals(first.cycle)).toBe(0);
    // try 2 failed and no retry was opened (automatic charge off, no card): it was the last try
    await decline(second);
    await handle(second);
    const evs = await events(second, "recurring_charge_failed_final");
    expect(evs.map((e) => e.entity_type).sort()).toEqual(["contact", "deal"]);
    expect(evs[0].payload).toMatchObject({ cycle_id: first.cycle, attempt: 2, source: "provider" });
    await process(second);
    expect(await runsOf(onDeal, deal)).toBe(1);
    // a later try (SUB-08's card page opened one) that fails again: no second final event for the cycle
    const late = await retry(first, 3);
    await decline(late);
    await handle(late);
    expect(await finals(first.cycle)).toBe(2);

    // attempt 4 (day 7): once
    const other = await charge({ contact, deal: null });
    const last = await retry(other, 4);
    await decline(last);
    await handle(last);
    expect(await events(last, "recurring_charge_failed_final")).toHaveLength(1);
    expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status as s from public.recurring_billings where id = $1", [other.billing])).s)).toBe("failed");
    await handle(last);
    expect(await finals(other.cycle)).toBe(1);
    // the once-per-cycle marker goes with its cycle (composite FK, on delete cascade): deleting the billing takes it
    const markers = (cycle: string) =>
      asAdmin((q) => count(q, "select 1 from app.recurring_charge_final_events where organization_id = $1 and cycle_id = $2", [org, cycle]));
    expect(await markers(other.cycle)).toBe(1);
    await asAdmin((q) => q("delete from public.recurring_billings where id = $1", [other.billing]));
    expect(await asAdmin((q) => count(q, "select 1 from public.recurring_billing_cycles where id = $1", [other.cycle]))).toBe(0);
    expect(await markers(other.cycle)).toBe(0);

    // a settled cycle (collected by hand before the last try's handling): nothing
    const settled = await charge({ contact, deal: null });
    const settledLast = await retry(settled, 4);
    await decline(settledLast);
    await settle(settled.cycle);
    await handle(settledLast);
    expect(await finals(settled.cycle)).toBe(0);
  });

  it("(836) ד: a send step of these rules takes a service template only", async () => {
    const tpl = (type: string) =>
      insert("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', $3, $4) returning id", [
        org,
        `תבנית ${++n}`,
        type,
        "שלום {שם פרטי}, {שם העסק}",
      ]);
    const service = await tpl("requested_document");
    const marketing = await tpl("marketing");
    for (const trigger of ["recurring_charge_failed", "recurring_charge_failed_final"]) {
      expect(await rule("contact", trigger, [{ type: "send_sms", template_id: service }])).toBeTruthy();
      const error = await rule("contact", trigger, [{ type: "send_sms", template_id: marketing }]).then(
        () => null,
        (e: { hint?: string }) => e,
      );
      expect(error?.hint).toBe("automation:recurring_charge_service");
    }
    // other rules keep marketing templates
    expect(await rule("contact", "created", [{ type: "send_sms", template_id: marketing }])).toBeTruthy();
  });

  it("without one of the plan keys the event is written but no rule runs", async () => {
    const contact = await newContact();
    const onContact = await rule("contact");
    await setFlags({ recurring_billing: true, recurring_auto_charge: false, payments: true });
    const failed = await charge({ contact, deal: null });
    await end(failed.id, "failed");
    expect(await events(failed.id)).toHaveLength(1);
    await process(failed.id);
    expect(await runsOf(onContact, contact)).toBe(0);
    await setFlags(FLAGS);
  });

  it("AUT-06: the facts are the charge; a retry holds only while it is failed and its cycle not settled", async () => {
    const contact = await newContact();
    const failed = await charge({ contact, deal: null });
    await end(failed.id, "failed");
    const ev = (await events(failed.id))[0];
    const facts = await asAdmin(async (q) =>
      (
        await one<{ f: Record<string, unknown> | null }>(q, "select app.automation_run_facts('recurring_charge_failed', '{}'::jsonb, 'contact', $1, $2, $3) as f", [
          org,
          contact,
          `event:${ev.id}`,
        ])
      ).f,
    );
    expect(facts).toEqual({ cycle_id: failed.cycle, charge_id: failed.id });
    const holds = () =>
      asAdmin(async (q) =>
        (
          await one<{ h: boolean }>(
            q,
            "select app.automation_event_still_holds('recurring_charge_failed', '{}'::jsonb, 'contact', $1, $2, app.automation_record('contact', $1, $2), $3) as h",
            [org, contact, JSON.stringify(facts)],
          )
        ).h,
      );
    expect(await holds()).toBe(true);
    // the cycle collected otherwise (skipped here) settles it
    await settle(failed.cycle);
    expect(await holds()).toBe(false);
  });
});
