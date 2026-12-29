import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Person = { lead_id: string | null; contact_id: string | null };

/**
 * Weekly review of 29 December 2026 (migration review_1229_customer_moves):
 * RVW-256 / RVW-257: a conversion or a merge moves the CAL-16 deposit hold and the TKT-05 survey request with the person, as
 *   021612 / 021598 move the waiting job, so the composers' rule no longer answers 'customer_changed'.
 * RVW-260: a lead merged into a converted lead sends the duplicate's tickets, waitlist entries, enrollments and policy events
 *   to the kept lead's contact (RVW-196's rule).
 * The rows are made in replica mode with stand-in ids for the meeting, link, ticket and page: only the person columns matter.
 */
describe("conversion and merge move what waits for the person (RVW-256, RVW-257, RVW-260)", () => {
  let owner: U;
  let org: string;

  const holdOf = (id: string) =>
    asAdmin(async (q) => (await q<Person>("select lead_id, contact_id from app.booking_deposit_holds where id = $1", [id])).rows[0]);
  const requestOf = (id: string) =>
    asAdmin(async (q) => (await q<Person>("select lead_id, contact_id from app.ticket_survey_requests where id = $1", [id])).rows[0]);
  const personOf = (table: string, id: string) =>
    asAdmin(async (q) => (await q<Person>(`select lead_id, contact_id from public.${table} where id = $1`, [id])).rows[0]);

  /** A queued hold and a queued survey request of one person, each with its job id. */
  const waitingFor = async (person: Person) => {
    const hold = randomUUID();
    const request = randomUUID();
    const holdJob = randomUUID();
    const requestJob = randomUUID();
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        `insert into app.booking_deposit_holds (id, organization_id, meeting_id, link_id, lead_id, contact_id, due_at, outcome, job_id, job_channel)
         values ($1, $2, gen_random_uuid(), gen_random_uuid(), $3, $4, now() + interval '1 hour', 'queued', $5, 'email')`,
        [hold, org, person.lead_id, person.contact_id, holdJob],
      );
      await q(
        `insert into app.ticket_survey_requests (id, organization_id, ticket_id, lead_id, contact_id, outcome, channel, job_id)
         values ($1, $2, gen_random_uuid(), $3, $4, 'queued', 'email', $5)`,
        [request, org, person.lead_id, person.contact_id, requestJob],
      );
    });
    return { hold, request, holdJob, requestJob };
  };

  /** The composers' rules for a job whose payload names `person` (stand-in meeting and ticket: never 'customer_changed' when the person matches). */
  const refusals = (w: Awaited<ReturnType<typeof waitingFor>>, person: Person) =>
    asAdmin(async (q) => {
      const payload = (extra: Record<string, string>) =>
        JSON.stringify({ channel: "email", ...(person.contact_id ? { contact_id: person.contact_id } : { lead_id: person.lead_id }), ...extra });
      const deposit = (
        await q<{ r: string | null }>(
          `select app.booking_deposit_refusal($1, jsonb_populate_record(null::app.jobs, jsonb_build_object('id', $2::text, 'payload', $3::jsonb)),
                    $4, $5, jsonb_populate_record(null::public.message_templates, '{"notice_kind":"deposit_reminder","message_type":"booking_deposit"}'::jsonb)) as r`,
          [org, w.holdJob, payload({ booking_deposit_id: w.hold }), person.lead_id, person.contact_id],
        )
      ).rows[0].r;
      const survey = (
        await q<{ r: string | null }>(
          `select app.ticket_survey_refusal($1, jsonb_populate_record(null::app.jobs, jsonb_build_object('id', $2::text, 'payload', $3::jsonb)),
                    $4, $5, jsonb_populate_record(null::public.message_templates, '{"notice_kind":"ticket_survey","message_type":"ticket_survey"}'::jsonb)) as r`,
          [org, w.requestJob, payload({ ticket_survey_request_id: w.request }), person.lead_id, person.contact_id],
        )
      ).rows[0].r;
      return { deposit, survey };
    });

  const convert = async (lead: string) => {
    const r = await asUser(owner.id, async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1) as r", [lead])).rows[0].r);
    expect(r.contact_id).toBeTruthy();
    return r.contact_id;
  };
  const merge = (type: "lead" | "contact", keep: string, dup: string) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}'::jsonb)", [org, type, keep, dup]));
  const newContact = (name: string) =>
    asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).rows[0].id);

  beforeAll(async () => {
    owner = await createUser("r1229-owner");
    org = await createOrg(owner.id, "עסק הסקירה");
  });

  it("RVW-256 / RVW-257: a conversion moves the hold and the survey request to the contact, and the composers' rules accept the rewritten job", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד שהומר", email: "conv1229@example.test" });
    const w = await waitingFor({ lead_id: lead, contact_id: null });
    expect((await refusals(w, { lead_id: lead, contact_id: null })).deposit).not.toBe("customer_changed");
    const contact = await convert(lead);
    expect(await holdOf(w.hold)).toEqual({ lead_id: null, contact_id: contact });
    expect(await requestOf(w.request)).toEqual({ lead_id: null, contact_id: contact });
    // the job as 021612 rewrote it (the contact) passes the customer check; the old payload (the lead) is refused
    const now = await refusals(w, { lead_id: null, contact_id: contact });
    expect(now.deposit).not.toBe("customer_changed");
    expect(now.survey).not.toBe("customer_changed");
    expect((await refusals(w, { lead_id: lead, contact_id: null })).deposit).toBe("customer_changed");
  });

  it("RVW-256 / RVW-257: a contact merge moves them to the kept contact; a lead merge to the kept lead", async () => {
    const keep = await newContact("נשאר");
    const dup = await newContact("כפול");
    const w = await waitingFor({ lead_id: null, contact_id: dup });
    await merge("contact", keep, dup);
    expect(await holdOf(w.hold)).toEqual({ lead_id: null, contact_id: keep });
    expect(await requestOf(w.request)).toEqual({ lead_id: null, contact_id: keep });
    expect((await refusals(w, { lead_id: null, contact_id: keep })).survey).not.toBe("customer_changed");

    const keepLead = await insertLead(owner.id, org, { full_name: "ליד נשאר" });
    const dupLead = await insertLead(owner.id, org, { full_name: "ליד כפול" });
    const l = await waitingFor({ lead_id: dupLead, contact_id: null });
    await merge("lead", keepLead, dupLead);
    expect(await holdOf(l.hold)).toEqual({ lead_id: keepLead, contact_id: null });
    expect(await requestOf(l.request)).toEqual({ lead_id: keepLead, contact_id: null });
  });

  it("RVW-260: a lead merged into a converted lead sends its rows to the kept lead's contact", async () => {
    const keepLead = await insertLead(owner.id, org, { full_name: "ליד מומר", email: "keep1229@example.test" });
    const contact = await convert(keepLead);
    const dupLead = await insertLead(owner.id, org, { full_name: "ליד כפול למומר" });
    const w = await waitingFor({ lead_id: dupLead, contact_id: null });
    const ticket = randomUUID();
    const entry = randomUUID();
    const enrollment = randomUUID();
    const event = randomUUID();
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("insert into public.tickets (id, organization_id, number, subject, lead_id) values ($1, $2, 990001, 'פנייה', $3)", [ticket, org, dupLead]);
      await q("insert into public.booking_waitlist_entries (id, organization_id, page_id, wanted_on, lead_id) values ($1, $2, gen_random_uuid(), current_date + 3, $3)", [entry, org, dupLead]);
      await q("insert into public.class_enrollments (id, organization_id, meeting_id, lead_id) values ($1, $2, gen_random_uuid(), $3)", [enrollment, org, dupLead]);
      await q("insert into public.meeting_policy_events (id, organization_id, meeting_id, kind, action, lead_id) values ($1, $2, gen_random_uuid(), 'late_cancel', 'fee', $3)", [event, org, dupLead]);
    });
    await merge("lead", keepLead, dupLead);
    const onContact = { lead_id: null, contact_id: contact };
    expect(await personOf("tickets", ticket)).toEqual(onContact);
    expect(await personOf("booking_waitlist_entries", entry)).toEqual(onContact);
    expect(await personOf("class_enrollments", enrollment)).toEqual(onContact);
    expect(await personOf("meeting_policy_events", event)).toEqual(onContact);
    expect(await holdOf(w.hold)).toEqual(onContact);
    expect(await requestOf(w.request)).toEqual(onContact);
  });
  it("RVW-259: the three schema-app tables lose rows that ended more than 13 months ago; newer rows stay", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד ותיק" });
    const ids = await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const r = async (sql: string, params: unknown[]) => (await q<{ id: string }>(sql, params)).rows[0].id;
      return {
        oldReply: await r("insert into app.whatsapp_auto_replies (organization_id, lead_id, day, job_id) values ($1, $2, (now() - interval '14 months')::date, gen_random_uuid()) returning id", [org, lead]),
        newReply: await r("insert into app.whatsapp_auto_replies (organization_id, lead_id, day, job_id) values ($1, $2, current_date, gen_random_uuid()) returning id", [org, lead]),
        oldDraft: await r(
          `insert into app.agency_reports (organization_id, month, period_from, period_to, snapshot, created_at)
           values ($1, date_trunc('month', now() - interval '15 months')::date, date_trunc('month', now() - interval '15 months')::date,
                   date_trunc('month', now() - interval '15 months')::date, '{}', now() - interval '14 months') returning id`,
          [org],
        ),
        newApproved: await r(
          `insert into app.agency_reports (organization_id, month, period_from, period_to, snapshot, status, created_at, approved_at, expires_at, token_hash)
           values ($1, date_trunc('month', now() - interval '15 months')::date, date_trunc('month', now() - interval '15 months')::date,
                   date_trunc('month', now() - interval '15 months')::date, '{}', 'approved', now() - interval '15 months',
                   now() - interval '15 months', now() - interval '11 months', md5(gen_random_uuid()::text)) returning id`,
          [org],
        ),
        oldSurvey: await r("insert into app.nps_requests (organization_id, contact_id, channel, created_at, expires_at) values ($1, gen_random_uuid(), 'email', now() - interval '15 months', now() - interval '14 months') returning id", [org]),
        newSurvey: await r("insert into app.nps_requests (organization_id, contact_id, channel) values ($1, gen_random_uuid(), 'email') returning id", [org]),
      };
    });
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    const left = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `select id from app.whatsapp_auto_replies where id = any($1::uuid[]) union all select id from app.agency_reports where id = any($1::uuid[])
           union all select id from app.nps_requests where id = any($1::uuid[])`,
          [Object.values(ids)],
        )
      ).rows.map((r) => r.id).sort(),
    );
    expect(left).toEqual([ids.newReply, ids.newApproved, ids.newSurvey].sort());
  });
});
