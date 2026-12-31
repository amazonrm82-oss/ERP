import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, TEST_DB_URL, type Query } from "./helpers";

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * Wave 4 completion, item 10 (a): a meeting WhatsApp (CAL-12 through an approved marked Cloud template) that waits on the
 * wallet falls back, once, to CAL-12's own SMS and email chooser (app.meeting_customer_template), mirroring PKG-03's (775) ב:
 * only for a wallet wait (never a consent or block refusal), never when a charge was taken on any lease, never past the
 * event, never to a service-blocked address; the waiting job is cancelled first and the meeting row moves to the new job.
 */
describe("a meeting WhatsApp waiting on the wallet falls back to SMS or email (item 10 a)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let seq = (process.pid % 100000) * 1000 + 617;
  const next = () => (seq += 1);
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;
  const FEATURES = { whatsapp_inbox: true, meeting_reminders: true, sms: false };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const phone = () => `05${String(40000000 + next()).slice(-8)}`;
  const contact = (first: string, email = true) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, phone, preferred_channel, email) values ($1, $2, $3, $4, 'whatsapp', $5) returning id",
          [org, first, owner.id, phone(), email ? `f${next()}@example.com` : null],
        )
      ).id,
    );
  const meeting = (contactId: string, minutes = 180) =>
    asAdmin(async (q) => {
      await q("update app.meeting_confirm_buckets set day = date '2000-01-01' where organization_id = $1", [org]);
      return null;
    }).then(() =>
      asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            `insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, reminder_minutes)
             values ($1, 'פגישה', now() + make_interval(mins => $2), now() + make_interval(mins => $2 + 60), $3, 15) returning id`,
            [org, minutes, contactId],
          )
        ).id,
      ),
    );
  const jobsOf = (meetingId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; payload: Answer; status: string; last_error: string | null }>(
          "select id, payload, status, last_error from app.jobs where payload ->> 'meeting_id' = $1 order by created_at, id",
          [meetingId],
        )
      ).rows,
    );
  const row = (meetingId: string) =>
    asAdmin(async (q) =>
      one<{ outcome: string; job_id: string; whatsapp_fallback: string | null }>(
        q,
        "select outcome, job_id, whatsapp_fallback from app.meeting_customer_messages where meeting_id = $1 and kind = 'confirm'",
        [meetingId],
      ),
    );
  const claim = async (jobId: string): Promise<Claimed> => {
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
    const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).r);
  const run = () => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_whatsapp_meeting_fallbacks($1) as n", [[org, otherOrg]])).n);
  const price = (agorot: number) => asAdmin((q) => q("update app.whatsapp_prices set price_agorot = $1 where category = 'utility'", [agorot]));
  // a WhatsApp meeting job that went to the composer and now waits on the wallet
  const waiting = async (first: string, opts: { waitedMinutes?: number; email?: boolean } = {}) => {
    const c = await contact(first, opts.email ?? true);
    const m = await meeting(c);
    const [job] = await jobsOf(m);
    expect(job.payload.channel).toBe("whatsapp");
    await price(100000);
    expect(await compose(await claim(job.id))).toEqual({ refused: "whatsapp_balance" });
    await price(20);
    await asAdmin((q) =>
      q("update app.whatsapp_sends set balance_wait_since = now() - make_interval(mins => $2) where job_id = $1", [job.id, opts.waitedMinutes ?? 20]),
    );
    return { contact: c, meeting: m, job: job.id };
  };

  beforeAll(async () => {
    owner = await createUser("wamf-owner");
    org = await createOrg(owner.id, "קליניקה עם ארנק ריק");
    outsider = await createUser("wamf-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) => q("update public.organizations set timezone = 'Pacific/Kiritimati' where id = $1", [org]));
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await one<{ id: string }>(
          q,
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(320000000000 + next())],
        )
      ).id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, envelope(`VG9rZW4${org.slice(0, 4)}`)]);
      return made;
    });
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [conn]);
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'whatsapp_templates_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('whatsapp_templates_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      await q(
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('utility', 20, 20)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
      await q("select app.whatsapp_balance_move($1, 'grant', 5000, null, null, null, null)", [org]);
    });
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    await asUser(owner.id, async (q) => {
      const v = [org, true];
      const updated = await q("update public.org_message_settings set meeting_confirm = $2, window_from = '00:00', window_until = '23:59', skip_rest_days = false where organization_id = $1", v);
      if (updated.rowCount === 0) {
        await q("insert into public.org_message_settings (organization_id, meeting_confirm, window_from, window_until, skip_rest_days) values ($1, $2, '00:00', '23:59', false)", v);
      }
    });
    const tpl = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'meeting_confirm_wallet', 'he', 'utility', 'שלום {{1}}, הפגישה נקבעה ל-{{2}} בשעה {{3}}.') returning id",
          [org],
        )
      ).id,
    );
    await asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set automatic_kind = 'meeting_confirm' where id = $1", [tpl]));
    expect(await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_template_submit($1, $2) as r", [org, tpl])).r)).toMatchObject({
      status: "approved",
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null where organization_id = any($1) and status in ('queued', 'failed', 'running')", [[org, otherOrg]]);
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
      if (hadFake === null) await q("delete from app.settings where key = 'whatsapp_templates_fake'");
      else await q("update app.settings set value = $1 where key = 'whatsapp_templates_fake'", [hadFake]);
    });
    await closePool();
  });

  it("a job that waited one retry on the wallet is cancelled and goes once by email, with its event_at; the meeting row follows it", async () => {
    const w = await waiting("נועה");
    expect(await run()).toBeGreaterThanOrEqual(1);
    const jobs = await jobsOf(w.meeting);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ id: w.job, status: "refused", last_error: "refused:whatsapp_fallback" });
    expect(jobs[1].payload).toMatchObject({
      channel: "email",
      message_type: "meeting_reminder",
      meeting_id: w.meeting,
      contact_id: w.contact,
      event_at: jobs[0].payload.event_at,
    });
    expect(jobs[1].status).toBe("queued");
    expect(await row(w.meeting)).toEqual({ outcome: "queued", job_id: jobs[1].id, whatsapp_fallback: "fell_back" });
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select pending as n from app.job_cancel_counts where organization_id = $1 and reason = 'whatsapp_fallback'", [org])).n)).toBeGreaterThanOrEqual(1);
    // once
    await run();
    expect(await jobsOf(w.meeting)).toHaveLength(2);
    // a later change of the meeting cancels the fallback job (the row points at it)
    await asUser(owner.id, (q) => q("update public.meetings set status = 'cancelled' where id = $1", [w.meeting]));
    expect((await jobsOf(w.meeting))[1]).toMatchObject({ status: "refused", last_error: "refused:meeting_changed" });
  });

  it("a fresh wait is not judged yet; one whose next try is past the event is", async () => {
    const w = await waiting("טל", { waitedMinutes: 1 });
    await run();
    expect(await jobsOf(w.meeting)).toHaveLength(1);
    expect((await row(w.meeting)).whatsapp_fallback).toBeNull();
    await asAdmin((q) => q("update app.jobs set next_run_at = (payload ->> 'event_at')::timestamptz where id = $1", [w.job]));
    await run();
    const jobs = await jobsOf(w.meeting);
    expect(jobs.map((j) => j.payload.channel)).toEqual(["whatsapp", "email"]);
  });

  it("a charge taken on an earlier lease, a passed event or no address left: no fallback, the WhatsApp job is left as it is", async () => {
    const charged = await waiting("רון");
    await asAdmin((q) => q("update app.whatsapp_sends set charged_at = now() - interval '1 hour', refunded_at = now() where job_id = $1", [charged.job]));
    const late = await waiting("דנה");
    await asAdmin((q) => q("update app.jobs set payload = payload || jsonb_build_object('event_at', to_char((now() - interval '1 minute') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"')) where id = $1", [late.job]));
    const none = await waiting("גיל", { email: false });
    await run();
    for (const [w, outcome] of [
      [charged, "maybe_sent"],
      [late, "expired"],
      [none, "no_channel"],
    ] as const) {
      const jobs = await jobsOf(w.meeting);
      expect(jobs, outcome).toHaveLength(1);
      expect(jobs[0].status, outcome).toBe("queued");
      expect((await row(w.meeting)).whatsapp_fallback, outcome).toBe(outcome);
    }
  });

  it("RVW-269: a customer who prefers English with no English SMS or email template ends no_channel and the owners are told", async () => {
    const w = await waiting("Emma");
    await asAdmin((q) => q("update public.contacts set preferred_locale = 'en' where id = $1", [w.contact]));
    // the English system templates HEB-07 seeds for an English customer, switched off: no English SMS or email template
    await asAdmin((q) => q("update public.message_templates set is_active = false where organization_id = $1 and locale = 'en' and notice_kind = 'meeting_confirm'", [org]));
    await asAdmin((q) => q("update app.message_refusal_notices set notified_on = date '2000-01-01' where organization_id = $1 and reason = 'english_missing:meeting_confirm'", [org]));
    await run();
    expect(await jobsOf(w.meeting)).toHaveLength(1);
    expect((await row(w.meeting)).whatsapp_fallback).toBe("no_channel");
    const told = await asAdmin(async (q) =>
      (
        await q<{ user_id: string; body: string }>(
          "select user_id, body from public.notifications where organization_id = $1 and title = 'הודעה ללקוח לא נשלחה' and body like '%אישור פגישה%'",
          [org],
        )
      ).rows,
    );
    expect(told.map((t) => t.user_id)).toEqual([owner.id]);
    expect(
      await asAdmin(async (q) =>
        (await one<{ d: string }>(q, "select notified_on::text as d from app.message_refusal_notices where organization_id = $1 and reason = 'english_missing:meeting_confirm'", [org])).d,
      ),
    ).not.toBe("2000-01-01");
    await asAdmin((q) => q("update public.message_templates set is_active = true where organization_id = $1 and locale = 'en' and notice_kind = 'meeting_confirm'", [org]));
  });

  it("never past a block: the customer's email blocklisted, or the number blocked on WhatsApp", async () => {
    const mail = await waiting("אלה");
    const address = await asAdmin(async (q) => (await one<{ e: string }>(q, "select email as e from public.contacts where id = $1", [mail.contact])).e);
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'email', $2, 'other')", [org, [address]]));
    const wa = await waiting("אביב");
    const num = await asAdmin(async (q) => (await one<{ p: string }>(q, "select phone_e164 as p from public.contacts where id = $1", [wa.contact])).p);
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'whatsapp', $2, 'other')", [org, [num]]));
    await run();
    for (const w of [mail, wa]) {
      expect(await jobsOf(w.meeting)).toHaveLength(1);
      expect((await row(w.meeting)).whatsapp_fallback).toBe("blocked");
    }
  });

  it("review: a cap_wait left from an earlier wallet wait is not a wait now (last_error must still say so)", async () => {
    const w = await waiting("שקד");
    await asAdmin((q) => q("update app.jobs set last_error = 'waiting:sending_hours' where id = $1", [w.job]));
    await run();
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.whatsapp_meeting_fallback_one($1) as r", [w.job])).r)).toBe("not_due");
    expect(await jobsOf(w.meeting)).toHaveLength(1);
    expect((await row(w.meeting)).whatsapp_fallback).toBeNull();
    await asAdmin((q) => q("update app.jobs set last_error = 'waiting:whatsapp_balance' where id = $1", [w.job]));
    await run();
    expect((await jobsOf(w.meeting)).map((j) => j.payload.channel)).toEqual(["whatsapp", "email"]);
  });

  it("a job that ended refused whatsapp_balance_expired falls back once; the ended job is left as it is", async () => {
    const w = await waiting("ים");
    await asAdmin((q) =>
      q(
        "update app.jobs set status = 'refused', last_error = 'refused:whatsapp_balance_expired', finished_at = now(), lease_id = null, locked_until = null where id = $1",
        [w.job],
      ),
    );
    await run();
    const jobs = await jobsOf(w.meeting);
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ id: w.job, status: "refused", last_error: "refused:whatsapp_balance_expired" });
    expect(jobs[1].payload).toMatchObject({ channel: "email", meeting_id: w.meeting, event_at: jobs[0].payload.event_at });
    expect(await row(w.meeting)).toEqual({ outcome: "queued", job_id: jobs[1].id, whatsapp_fallback: "fell_back" });
  });

  it("review: a held lock (a person deleting the meeting, or the job's row) is skipped at once and the job is tried again later", async () => {
    for (const lock of ["delete from public.meetings where id = $1", "select 1 from app.jobs where id = $2 for update"]) {
      const w = await waiting("לי");
      const holder = new Client({ connectionString: TEST_DB_URL });
      await holder.connect();
      try {
        await holder.query("begin");
        await holder.query(lock.includes("$2") ? lock.replace("$2", "$1") : lock, [lock.includes("$2") ? w.job : w.meeting]);
        const started = Date.now();
        await asAdmin(async (q) => {
          await q("set local lock_timeout = '20s'");
          await q("select app.run_whatsapp_meeting_fallbacks($1)", [[org]]);
        });
        expect(Date.now() - started, lock).toBeLessThan(10000);
        expect(await jobsOf(w.meeting), lock).toHaveLength(1);
        expect((await row(w.meeting)).whatsapp_fallback, lock).toBeNull();
      } finally {
        await holder.query("rollback");
        await holder.end();
      }
      await run();
      expect((await jobsOf(w.meeting)).map((j) => j.payload.channel), lock).toEqual(["whatsapp", "email"]);
    }
  });

  it("a consent refusal or a sent message is never a wallet wait; another business is never touched", async () => {
    const c = await contact("עומר");
    const m = await meeting(c);
    const [job] = await jobsOf(m);
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', last_error = 'refused:consent_suppressed', finished_at = now(), lease_id = null where id = $1", [job.id]),
    );
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.whatsapp_meeting_fallback_one($1) as r", [job.id])).r)).toBe("not_due");
    await run();
    expect(await jobsOf(m)).toHaveLength(1);
    expect((await row(m)).whatsapp_fallback).toBeNull();
    // only the server: no client may call it
    for (const role of ["authenticated", "anon", "service_role"]) {
      expect(
        await asAdmin(async (q) => (await one<{ x: boolean }>(q, "select has_function_privilege($1, 'app.run_whatsapp_meeting_fallbacks(uuid[], integer)', 'execute') as x", [role])).x),
      ).toBe(false);
    }
  });
});
