import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { asAdmin, asService, closePool, createOrg, createUser, insertLead, TEST_DB_URL } from "./helpers";

// SMS-06 follow-ups (BACKLOG wave 3 item 9; migration _sms_packs_followups.sql).
const KEY = "test-consent-key";

type Claimed = { id: string; lease: string };
type Answer = Record<string, unknown>;

const load = (org: string, pack = 300) => asAdmin((q) => q("select app.sms_balance_move($1, 'grant', $2, null, $2, null, null)", [org, pack]));
const charge = (org: string, segments: number, job: string) => asAdmin((q) => q("select app.sms_balance_move($1, 'charge', $2, $3, null, null, null)", [org, -segments, job]));
const balanceOf = async (org: string) =>
  asAdmin(async (q) => (await q<{ balance: number }>("select balance from app.sms_balances where organization_id = $1", [org])).rows[0]?.balance ?? null);
const uuid = () => asAdmin(async (q) => (await q<{ id: string }>("select gen_random_uuid() as id")).rows[0].id);
const enqueue = (org: string, payload: Answer) =>
  asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [org, JSON.stringify(payload)])).rows[0].id);
const claim = async (id: string): Promise<Claimed> => {
  await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [id]));
  const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
  const job = rows.find((r) => r.id === id);
  expect(job, "claimed").toBeDefined();
  return job as Claimed;
};
const maySend = async (job: Claimed) => {
  await asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       select j.organization_id, '00:00', '24:00', false from app.jobs j where j.id = $1
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [job.id],
    );
    await q("update app.message_send_rate r set sent = 0 from app.jobs j where j.id = $1 and r.organization_id = j.organization_id", [job.id]);
    await q("update app.message_system_rate set sent = 0");
  });
  return asService(async (q) => (await q<{ r: Answer }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r);
};
const compose = (job: Claimed) =>
  asService(async (q) => (await q<{ r: Answer }>("select public.sms_job_compose($1, $2, 'https://mexuz.test') as r", [job.id, job.lease])).rows[0].r);
const waitSince = (id: string) =>
  asAdmin(async (q) => (await q<{ w: string | null }>("select sms_balance_wait_since::text as w from app.jobs where id = $1", [id])).rows[0].w);

describe("SMS-06 follow-ups", () => {
  let owner: { id: string };
  let org: string, orgB: string, closedOrg: string;
  let template: string;

  const allowSms = (ids: string[]) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"sms\": true, \"meeting_reminders\": true, \"punch_cards\": true, \"signatures\": true}'::jsonb where organization_id = any($1::uuid[])",
        [ids],
      ),
    );
  const smsTemplate = (o: string, type: string, notice: string | null, channel = "sms") =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body, is_active, notice_kind) values ($1, $2, $3, $4, $5, 'שלום', true, $6) returning id",
            [o, `t-${Math.random().toString(36).slice(2, 10)}`, channel, type, channel === "email" ? "שלום" : null, notice],
          )
        ).rows[0].id,
    );
  const contact = (o: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.contacts (organization_id, first_name, phone, email, owner_id) values ($1, 'דנה', '050-1112233', 'dana@example.test', $2) returning id",
            [o, owner.id],
          )
        ).rows[0].id,
    );

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("sms06f-owner");
    org = await createOrg(owner.id, "עסק השלמות");
    orgB = await createOrg(owner.id, "עסק השלמות ב");
    closedOrg = await createOrg(owner.id, "עסק בלי יתרה");
    await allowSms([org, orgB, closedOrg]);
    await asAdmin((q) => q("update public.organizations set phone = '03-5550000' where id = any($1::uuid[])", [[org, orgB, closedOrg]]));
    template = await smsTemplate(org, "requested_document", null);
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));
  afterAll(() => closePool());

  describe("item 3: no SMS is chosen or queued while the channel is closed", () => {
    it("app.sms_channel_open: the flag and a balance loaded and not cleared", async () => {
      const open = (o: string) => asAdmin(async (q) => (await q<{ r: boolean }>("select app.sms_channel_open($1) as r", [o])).rows[0].r);
      expect(await open(closedOrg)).toBe(false);
      await load(orgB);
      expect(await open(orgB)).toBe(true);
      // a loaded balance that is empty keeps the channel open (it waits, owner (446) א)
      await charge(orgB, 300, await uuid());
      expect(await open(orgB)).toBe(true);
      await asAdmin((q) => q("select app.sms_balance_clear($1, 'test')", [orgB]));
      expect(await open(orgB)).toBe(false);
    });

    it("CAL-12, PKG-03 and SGN-03 go on to email while the channel is closed, and choose SMS once it is open", async () => {
      const o = await createOrg(owner.id, "עסק בוחר ערוץ");
      await allowSms([o]);
      const c = await contact(o);
      const meetingSms = await smsTemplate(o, "meeting_reminder", "meeting_confirm");
      const meetingEmail = await smsTemplate(o, "meeting_reminder", "meeting_confirm", "email");
      const punchSms = await smsTemplate(o, "punch_card_notice", "punch_card_low");
      const punchEmail = await smsTemplate(o, "punch_card_notice", "punch_card_low", "email");
      const sigSms = await smsTemplate(o, "requested_document", "signature_reminder");
      const sigEmail = await smsTemplate(o, "requested_document", "signature_reminder", "email");
      const picks = () =>
        asAdmin(
          async (q) =>
            (
              await q<{ meeting: string; punch: string; sig: string }>(
                `select (select template_id from app.meeting_customer_template($1, $2, null, 'meeting_confirm')) as meeting,
                        (select template_id from app.punch_card_notice_template($1, $2, 'low')) as punch,
                        (select template_id from app.signature_customer_template($1, $2, null)) as sig`,
                [o, c],
              )
            ).rows[0],
        );
      expect(await picks()).toEqual({ meeting: meetingEmail, punch: punchEmail, sig: sigEmail });
      await load(o);
      expect(await picks()).toEqual({ meeting: meetingSms, punch: punchSms, sig: sigSms });
    });

    it("review of 021365: the automatic quote reminder chooses SMS only while the channel is open", async () => {
      const o = await createOrg(owner.id, "עסק תזכורת הצעה");
      await allowSms([o]);
      // a customer with a phone and no email, so only SMS can carry the reminder
      const c = await asAdmin(
        async (q) =>
          (
            await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone, owner_id) values ($1, 'דנה', '050-1112244', $2) returning id", [
              o,
              owner.id,
            ])
          ).rows[0].id,
      );
      const reminder = await smsTemplate(o, "requested_document", "quote_reminder");
      const pick = () =>
        asAdmin(
          async (q) =>
            (
              await q<{ t: string | null }>(
                "select (select template_id from app.quote_reminder_template(jsonb_populate_record(null::public.quotes, jsonb_build_object('organization_id', $1::uuid, 'id', gen_random_uuid())), $2)) as t",
                [o, c],
              )
            ).rows[0].t,
        );
      expect(await pick()).toBeNull();
      await load(o);
      expect(await pick()).toBe(reminder);
    });

    it("the automation step send_sms fails with 'the business has no SMS balance' and queues nothing", async () => {
      const t = await smsTemplate(closedOrg, "requested_document", null);
      const l = await insertLead(owner.id, closedOrg, { full_name: "ליד", phone: "050-7654321", owner_id: owner.id });
      const rule = await asAdmin(
        async (q) =>
          (
            await q<{ id: string }>(
              `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, conditions, actions, is_active)
               values ($1, 'SMS', 'lead', 'created', '{}', '[]', $2, false) returning id`,
              [closedOrg, JSON.stringify([{ type: "send_sms", template_id: t }])],
            )
          ).rows[0].id,
      );
      const run = () =>
        asAdmin(async (q) => (await q<{ s: Answer[] }>("select app.run_automation_actions(a, 'lead', $2) as s from public.automations a where a.id = $1", [rule, l])).rows[0].s);
      const jobs = () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.jobs where payload ->> 'automation_id' = $1", [rule])).rows[0].n);
      expect(await run()).toEqual([{ action: "send_sms", status: "error", error: "the business has no SMS balance" }]);
      expect(await jobs()).toBe(0);
      await load(closedOrg);
      expect(await run()).toEqual([{ action: "send_sms", status: "ok" }]);
      expect(await jobs()).toBe(1);
      await asAdmin((q) => q("select app.sms_balance_clear($1, 'test')", [closedOrg]));
    });
  });

  it("item 4: a pass of the send check that the composer refuses for room does not start the 24 hours again", async () => {
    await asAdmin((q) => q("select app.sms_balance_clear($1, 'test')", [org]));
    await load(org, 300);
    // -50 exactly: a service SMS waits
    await charge(org, 350, await uuid());
    const l = await insertLead(owner.id, org, { full_name: "ליד", phone: "050-1234567", owner_id: owner.id });
    const id = await enqueue(org, { channel: "sms", message_type: "requested_document", template_id: template, lead_id: l });
    expect(await maySend(await claim(id))).toEqual({ may_send: false, reason: "sms_balance", retry: true });
    await asAdmin((q) => q("update app.jobs set sms_balance_wait_since = now() - interval '20 hours' where id = $1", [id]));
    const began = await waitSince(id);
    // one segment of room: the check passes a 1-segment need, the 2-segment text does not fit
    const refundJob = await uuid();
    await asAdmin((q) => q("select app.sms_balance_move($1, 'refund', 1, $2, null, null, null)", [org, refundJob]));
    await asAdmin((q) => q("update public.message_templates set body = $2 where id = $1", [template, "ש".repeat(100)]));
    try {
      const job = await claim(id);
      expect(await maySend(job)).toEqual({ may_send: true });
      expect(await waitSince(id)).toBe(began);
      expect(await compose(job)).toEqual({ refused: "sms_balance" });
      expect(await waitSince(id)).toBe(began);
      // so 24 hours from when it began, it is cancelled
      await asAdmin((q) => q("update app.jobs set sms_balance_wait_since = sms_balance_wait_since - interval '5 hours' where id = $1", [id]));
      expect(await maySend(await claim(id))).toEqual({ may_send: false, reason: "sms_balance_expired" });

      // a charge taken ends the wait
      const id2 = await enqueue(org, { channel: "sms", message_type: "requested_document", template_id: template, lead_id: l });
      await asAdmin((q) => q("update app.jobs set sms_balance_wait_since = now() - interval '1 hour' where id = $1", [id2]));
      await load(org, 300);
      const j2 = await claim(id2);
      expect(await maySend(j2)).toEqual({ may_send: true });
      expect(await waitSince(id2)).not.toBeNull();
      expect(typeof (await compose(j2)).text).toBe("string");
      expect(await waitSince(id2)).toBeNull();
    } finally {
      await asAdmin((q) => q("update public.message_templates set body = 'שלום' where id = $1", [template]));
    }
  });

  describe("item 2: failed delivery reports of several businesses are refunded in business order", () => {
    /** A charged SMS of the business with its public.messages row as sent; answers the message id and the job id. */
    const sentMessage = async (o: string) => {
      const l = await insertLead(owner.id, o, { full_name: "ליד", phone: "050-2223344", owner_id: owner.id });
      const job = await uuid();
      await charge(o, 1, job);
      const id = await asAdmin(
        async (q) =>
          (
            await q<{ id: string }>(
              "insert into public.messages (organization_id, lead_id, channel, direction, status, provider, provider_message_id, job_id, occurred_at) values ($1, $2, 'sms', 'outbound', 'sent', 'inforu', $3::text, $3::uuid, now()) returning id",
              [o, l, job],
            )
          ).rows[0].id,
      );
      return { id, job };
    };

    it("the update path is one statement trigger; one statement over two businesses gives both back", async () => {
      const kinds = await asAdmin(
        async (q) =>
          (
            await q<{ tgname: string; row: boolean; ins: boolean; upd: boolean }>(
              `select tgname::text, (tgtype & 1) = 1 as row, (tgtype & 4) = 4 as ins, (tgtype & 16) = 16 as upd
                 from pg_trigger where tgrelid = 'public.messages'::regclass and tgname like 'messages_sms_failed_refund%' order by tgname`,
            )
          ).rows,
      );
      expect(kinds).toEqual([
        { tgname: "messages_sms_failed_refund", row: true, ins: true, upd: false },
        { tgname: "messages_sms_failed_refund_batch", row: false, ins: false, upd: true },
      ]);
      await load(org);
      await load(orgB);
      const a = await sentMessage(org);
      const b = await sentMessage(orgB);
      const [beforeA, beforeB] = [await balanceOf(org), await balanceOf(orgB)];
      await asAdmin((q) => q("update public.messages set status = 'failed', provider_error_code = 'undelivered' where id = any($1::uuid[])", [[a.id, b.id]]));
      expect([await balanceOf(org), await balanceOf(orgB)]).toEqual([beforeA! + 1, beforeB! + 1]);
      // again: nothing more; delivered and unknown_* stay charged
      await asAdmin((q) => q("update public.messages set provider_error_code = 'again' where id = any($1::uuid[])", [[a.id, b.id]]));
      const c = await sentMessage(org);
      const d = await sentMessage(org);
      await asAdmin((q) => q("update public.messages set status = 'delivered' where id = $1", [c.id]));
      await asAdmin((q) => q("update public.messages set status = 'failed', provider_error_code = 'unknown_timeout' where id = $1", [d.id]));
      expect([await balanceOf(org), await balanceOf(orgB)]).toEqual([beforeA! - 1, beforeB! + 1]);
    });

    it("two reports in parallel, each over both businesses, both give back (no deadlock swallowed)", async () => {
      await load(org);
      await load(orgB);
      const [low, high] = [org, orgB].sort();
      const first = [await sentMessage(low), await sentMessage(high)];
      const second = [await sentMessage(high), await sentMessage(low)];
      const [beforeLow, beforeHigh] = [await balanceOf(low), await balanceOf(high)];
      const fail = (client: pg.Client, ids: string[]) =>
        client.query("update public.messages set status = 'failed', provider_error_code = 'undelivered' where id = any($1::uuid[])", [ids]);
      const one = new pg.Client({ connectionString: TEST_DB_URL });
      const two = new pg.Client({ connectionString: TEST_DB_URL });
      await one.connect();
      await two.connect();
      try {
        // the first report holds the lower business's balance row, as a refund half way through would
        await one.query("begin");
        await one.query("select 1 from app.sms_balances where organization_id = $1 for update", [low]);
        // the second report, over both businesses (rows high then low): it waits for the lower one first, holding nothing
        await two.query("begin");
        const secondRun = fail(two, second.map((m) => m.id));
        for (let i = 0; i < 100; i += 1) {
          const waiting = await asAdmin(
            async (q) => (await q<{ n: number }>("select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like 'update public.messages set status%'")).rows[0].n,
          );
          if (waiting > 0) break;
          await new Promise((r) => setTimeout(r, 20));
        }
        // the first report goes on to the higher business: it is not held by the second
        await fail(one, first.map((m) => m.id));
        await one.query("commit");
        await secondRun;
        await two.query("commit");
      } finally {
        await one.end();
        await two.end();
      }
      expect([await balanceOf(low), await balanceOf(high)]).toEqual([beforeLow! + 2, beforeHigh! + 2]);
    });
  });
});
