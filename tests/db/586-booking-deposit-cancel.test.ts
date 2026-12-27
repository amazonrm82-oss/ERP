import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const DAY = 86_400_000;
const ALL_WEEK = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "09:00", end: "23:00" }]]));
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00Z`).toISOString();
const SITE = "https://mexuzsystem.com";

/**
 * CAL-16 follow-up, owner's answer (960) ב: a booking whose deposit was not paid is cancelled after the page's hours (default
 * 24), with a service message (type booking_deposit) to the customer an hour before; never a paid or moved booking; the cancel
 * is the customer's side for the cancellation policy (no fee).
 */
describe("an unpaid deposit cancels the booking (CAL-16, owner (960) ב)", () => {
  let owner: U, rep: U;
  let org: string;
  let pageId: string;
  let token: string;
  let n = 0;
  const target = dayAhead(4);

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const submit = (startsAt: string, payload: R) =>
    asService(async (q) => (await q<{ r: R }>("select public.booking_submit($1, $2, $3, null, null, false) as r", [token, startsAt, JSON.stringify(payload)])).rows[0].r);
  /** A booking with its deposit link's provider page, made `hoursAgo` hours ago (the meeting and the link shifted together). */
  const book = async (hhmm: string, hoursAgo: number) => {
    n += 1;
    const reply = await submit(at(target, hhmm), { full_name: `לקוח ${n}`, phone: `050-66600${String(n).padStart(2, "0")}`, email: `deposit${n}@example.test` });
    expect(reply.status).toBe("booked");
    const m = await asAdmin(async (q) =>
      (await q<{ id: string; deposit_link_id: string; contact_id: string }>("select id, deposit_link_id, contact_id from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned'", [org, at(target, hhmm)])).rows[0],
    );
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = $2, created_at = now() - make_interval(secs => $3::double precision * 3600) where id = $1", [
        m.deposit_link_id,
        `https://pay.example.test/${n}`,
        hoursAgo,
      ]);
      await q("update public.meetings set created_at = now() - make_interval(secs => $2::double precision * 3600) where id = $1", [m.id, hoursAgo]);
      // the hold opened at booking keeps its deadline: shifted with the booking
      await q("update app.booking_deposit_holds set due_at = due_at - make_interval(secs => $2::double precision * 3600) where meeting_id = $1", [m.id, hoursAgo]);
    });
    return { ...m, manageToken: reply.manage_token as string };
  };
  const sweep = () => asAdmin(async (q) => (await q<{ n: number }>("select app.run_booking_deposit_sweep() as n")).rows[0].n);
  const holdOf = (meeting: string) =>
    asAdmin(async (q) => (await q<{ id: string; outcome: string; job_id: string | null; job_channel: string | null; cancelled_at: string | null; due_at: string }>("select id, outcome, job_id, job_channel, cancelled_at, due_at from app.booking_deposit_holds where meeting_id = $1", [meeting])).rows[0]);
  /** The reminder's job as ended (sent) `hoursAgo` hours ago. */
  const jobEnded = (job: string, hoursAgo: number) =>
    asAdmin((q) => q("update app.jobs set status = 'done', finished_at = now() - make_interval(secs => $2::double precision * 3600) where id = $1", [job, hoursAgo]));
  const statusOf = (meeting: string) => asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.meetings where id = $1", [meeting])).rows[0].s);
  const linkStatus = (link: string) => asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.payment_links where id = $1", [link])).rows[0].s);
  const compose = async (job: string) => {
    const lease = await asAdmin(async (q) =>
      (
        await q<{ lease_id: string }>(
          `with l as (select gen_random_uuid() as id)
           update app.jobs j set status = 'running', lease_id = l.id, send_checked_lease = l.id, usage_counted = true, attempts = 1,
                                 locked_until = now() + interval '5 minutes', composed_lease = null
             from l where j.id = $1 returning j.lease_id`,
          [job],
        )
      ).rows[0].lease_id,
    );
    return asService(async (q) => (await q<{ r: R }>("select public.email_job_compose($1, $2, $3) as r", [job, lease, SITE])).rows[0].r);
  };

  beforeAll(async () => {
    owner = await createUser("dc-owner");
    org = await createOrg(owner.id, "עסק המקדמות");
    rep = await addMember(org, owner.id, "member", "dc-rep");
    await asAdmin(async (q) => {
      await q("insert into app.settings (key, value) values ('payment_links_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("update public.organizations set timezone = 'UTC' where id = $1", [org]);
      await q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
        [org],
      );
      await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [rep.id, JSON.stringify(ALL_WEEK)]);
      // the message window open all day, so the queue's own hours never hold the test's job
      await q("insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days) values ($1, '00:00', '23:59', false) on conflict (organization_id) do update set window_from = '00:00', window_until = '23:59', skip_rest_days = false", [org]);
    });
    await setFeatures(org, { booking_deposits: true, payments: true, payment_links: true, cancellation_policy: true });
    const type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיעור', 60) returning id", [org])).rows[0].id,
    );
    const page = await asUser(rep.id, async (q) =>
      (
        await q<{ id: string; token: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, min_notice_minutes, max_days_ahead, slot_step_minutes, deposit_agorot) values ($1, $2, 'תור', $3, 0, 14, 60, 5000) returning id, token",
          [org, rep.id, type],
        )
      ).rows[0],
    );
    pageId = page.id;
    token = page.token;
    // a policy that would charge a late cancel: the automatic cancel must not
    await asUser(owner.id, (q) =>
      q(
        "insert into public.cancellation_policies (organization_id, enabled, late_hours, late_cancel_action, no_show_action, fee_agorot) values ($1, true, 168, 'fee', 'none', 10000)",
        [org],
      ),
    );
  });

  it("the page's hours: 24 by default, 1..168", async () => {
    const page = await asAdmin(async (q) => (await q<{ h: number }>("select deposit_cancel_hours as h from public.booking_pages where id = $1", [pageId])).rows[0]);
    expect(page.h).toBe(24);
    await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 48 where id = $1", [pageId]));
    await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 24 where id = $1", [pageId]));
    const bad = await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 0 where id = $1", [pageId])).catch((e: { code: string }) => e.code);
    expect(bad).toBe("23514");
  });

  it("nothing before an hour to the deadline; then one reminder (a service message of its own type) with the payment page", async () => {
    const early = await book("09:00", 10);
    // the hold is opened when the booking is made, with its deadline: the link's creation + the page's 24 hours
    const opened = await holdOf(early.id);
    expect(opened).toMatchObject({ outcome: "pending", job_id: null, cancelled_at: null });
    await sweep();
    expect((await holdOf(early.id)).outcome).toBe("pending");

    const due = await book("10:00", 23.5);
    await sweep();
    const hold = await holdOf(due.id);
    expect(hold).toMatchObject({ outcome: "queued", job_channel: "email", cancelled_at: null });
    // only once
    await sweep();
    const jobs = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.jobs where payload ->> 'booking_deposit_id' = $1", [hold.id])).rows[0].n);
    expect(jobs).toBe(1);
    const job = await asAdmin(async (q) => (await q<{ payload: R }>("select payload from app.jobs where id = $1", [hold.job_id])).rows[0].payload);
    expect(job).toMatchObject({ channel: "email", message_type: "booking_deposit", contact_id: due.contact_id, booking_deposit_id: hold.id });
    // the queue keeps the reminder until the meeting's start (the cancel waits for it)
    expect(Date.parse(String(job.event_at))).toBe(Date.parse(at(target, "10:00")));
    // the DRAFT templates were seeded, marked and of the type
    const templates = await asAdmin(async (q) => (await q<{ channel: string; wording_version: string }>("select channel, wording_version from public.message_templates where organization_id = $1 and notice_kind = 'deposit_reminder' order by channel", [org])).rows);
    expect(templates).toEqual([
      { channel: "email", wording_version: "deposit-draft-1" },
      { channel: "sms", wording_version: "deposit-draft-1" },
    ]);
    // the composer fills the meeting's day and time, the amount and the provider's page, which is clickable
    const answer = await compose(hold.job_id!);
    expect(answer.refused).toBeUndefined();
    expect(String(answer.text)).toContain(`https://pay.example.test/${n}`);
    expect(String(answer.text)).toContain("10:00");
    expect(answer.links).toEqual([`https://pay.example.test/${n}`]);
    // paid meanwhile: refused
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set status = 'paid' where id = $1", [due.deposit_link_id]);
    });
    expect((await compose(hold.job_id!)).refused).toBe("deposit_paid");
  });

  it("the deadline passed: the reminder first, then the cancel an hour after it was sent; a reminder still queued holds the cancel", async () => {
    const late = await book("11:00", 24.2);
    await sweep();
    // never cancelled before the customer was told
    expect(await statusOf(late.id)).toBe("planned");
    const hold = await holdOf(late.id);
    expect(hold.outcome).toBe("queued");
    // still in the queue (sending hours): the cancel waits for it
    await sweep();
    expect(await statusOf(late.id)).toBe("planned");
    // sent half an hour ago: still waiting
    await jobEnded(hold.job_id!, 0.5);
    await sweep();
    expect(await statusOf(late.id)).toBe("planned");
    // sent more than an hour ago: cancelled
    await jobEnded(hold.job_id!, 1.1);
    await sweep();
    expect(await statusOf(late.id)).toBe("cancelled");
    expect((await holdOf(late.id)).cancelled_at).not.toBeNull();
    expect(await linkStatus(late.deposit_link_id)).toBe("cancelled");
    // the cancellation policy recorded nothing: no late-cancel fee, no task
    const events = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.meeting_policy_events where meeting_id = $1", [late.id])).rows[0].n);
    expect(events).toBe(0);
    const notices = await asAdmin(async (q) => (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'תור בוטל: המקדמה לא שולמה'", [org])).rows);
    expect(notices.map((r) => r.user_id)).toContain(rep.id);
    // the audit entry of the cancel names no person
    const actor = await asAdmin(async (q) => (await q<{ a: string | null }>("select actor_id as a from public.audit_log where entity_type = 'meetings' and entity_id = $1 and action = 'update' order by created_at desc limit 1", [late.id])).rows[0]);
    expect(actor?.a ?? null).toBeNull();
  });

  it("never a paid booking, a moved one, or one whose time comes before the deadline", async () => {
    const paid = await book("12:00", 25);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set status = 'paid' where id = $1", [paid.deposit_link_id]);
    });
    const moved = await book("13:00", 25);
    // the meeting was made later than the link it carries (a customer's move)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.meetings set created_at = now() - interval '1 hour' where id = $1", [moved.id]);
    });
    await sweep();
    expect(await statusOf(paid.id)).toBe("planned");
    expect(await statusOf(moved.id)).toBe("planned");
    // a booking whose deadline falls after its own start is never cancelled by it
    await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 168 where id = $1", [pageId]));
    try {
      const soon = await book("14:00", 100);
      await sweep();
      expect(await statusOf(soon.id)).toBe("planned");
      expect((await holdOf(soon.id)).outcome).toBe("pending");
    } finally {
      await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 24 where id = $1", [pageId]));
    }
  });

  it("without the key nothing happens; regained, the reminder comes first and the cancel no earlier than an hour after it", async () => {
    const off = await book("15:00", 30);
    await setFeatures(org, { booking_deposits: false });
    try {
      await sweep();
      expect(await statusOf(off.id)).toBe("planned");
      expect((await holdOf(off.id)).outcome).toBe("pending");
    } finally {
      await setFeatures(org, { booking_deposits: true });
    }
    await sweep();
    expect(await statusOf(off.id)).toBe("planned");
    const hold = await holdOf(off.id);
    expect(hold.outcome).toBe("queued");
    await jobEnded(hold.job_id!, 1.1);
    await sweep();
    expect(await statusOf(off.id)).toBe("cancelled");
  });

  it("a customer with no usable address is cancelled at the deadline, after the reminder was decided", async () => {
    const bare = await book("16:00", 25);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.contacts set email = null, phone = null, phone_e164 = null where id = $1", [bare.contact_id]);
    });
    await sweep();
    expect((await holdOf(bare.id)).outcome).toBe("no_address");
    expect(await statusOf(bare.id)).toBe("planned");
    await sweep();
    expect(await statusOf(bare.id)).toBe("cancelled");
  });

  it("a later change of the page's hours never moves an existing booking", async () => {
    const kept = await book("17:00", 23.5);
    await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 72 where id = $1", [pageId]));
    try {
      await sweep();
      // still told an hour before the deadline kept when it was booked
      expect((await holdOf(kept.id)).outcome).toBe("queued");
    } finally {
      await asUser(rep.id, (q) => q("update public.booking_pages set deposit_cancel_hours = 24 where id = $1", [pageId]));
    }
  });

  it("nothing while the provider has not made the payment page yet", async () => {
    const pageless = await book("18:00", 25);
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set hosted_url = null where id = $1", [pageless.deposit_link_id]);
    });
    await sweep();
    expect(await holdOf(pageless.id)).toMatchObject({ outcome: "pending", job_id: null });
    expect(await statusOf(pageless.id)).toBe("planned");
  });

  it("a payment being recorded holds the link: busy, never cancelled; a link paid first is never cancelled", async () => {
    const racing = await book("19:00", 25);
    await sweep();
    const hold = await holdOf(racing.id);
    expect(hold.outcome).toBe("queued");
    await jobEnded(hold.job_id!, 1.1);
    // another session holds the link's row (a payment being recorded): the step does not wait and does not cancel
    const during = await asAdmin(async (q) => {
      await q("select 1 from public.payment_links where id = $1 for update", [racing.deposit_link_id]);
      return asAdmin(async (q2) => (await q2<{ r: string }>("select app.booking_deposit_step($1, $2, now()) as r", [org, racing.id])).rows[0].r);
    });
    expect(during).toBe("busy");
    expect(await statusOf(racing.id)).toBe("planned");
    // the payment lands first: the meeting stays
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.payment_links set status = 'paid' where id = $1", [racing.deposit_link_id]);
    });
    expect(await asAdmin(async (q) => (await q<{ r: string }>("select app.booking_deposit_step($1, $2, now()) as r", [org, racing.id])).rows[0].r)).toBe("closed");
    await sweep();
    expect(await statusOf(racing.id)).toBe("planned");
  });

  it("a reminder that fails to queue is tried three times, then the booking is left planned and the owner told", async () => {
    const failing = await book("20:00", 23.5);
    const bodies = await asAdmin(async (q) => (await q<{ id: string; body: string }>("select id, body from public.message_templates where organization_id = $1 and notice_kind = 'deposit_reminder'", [org])).rows);
    // an outside link makes the system's template not sendable
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.message_templates set body = body || ' www.example-outside.com' where organization_id = $1 and notice_kind = 'deposit_reminder'", [org]);
    });
    const tries = () => asAdmin(async (q) => (await q<{ tries: number; retry_at: string | null; gave_up_at: string | null; outcome: string }>("select tries, retry_at, gave_up_at, outcome from app.booking_deposit_holds where meeting_id = $1", [failing.id])).rows[0]);
    const retryNow = () => asAdmin((q) => q("update app.booking_deposit_holds set retry_at = now() - interval '1 minute', due_at = due_at - interval '2 hours' where meeting_id = $1", [failing.id]));
    try {
      await sweep();
      const first = await tries();
      expect(first).toMatchObject({ tries: 1, outcome: "pending", gave_up_at: null });
      expect(Date.parse(first.retry_at!) - Date.now()).toBeGreaterThan(10 * 60_000);
      // before the next try's time: nothing
      await sweep();
      expect((await tries()).tries).toBe(1);
      await retryNow();
      await sweep();
      const second = await tries();
      expect(second).toMatchObject({ tries: 2, outcome: "pending" });
      expect(Date.parse(second.retry_at!) - Date.now()).toBeGreaterThan(50 * 60_000);
      await retryNow();
      await sweep();
      const last = await tries();
      expect(last).toMatchObject({ tries: 3, outcome: "template" });
      expect(last.gave_up_at).not.toBeNull();
      // never cancelled automatically, the deadline long passed
      await sweep();
      expect(await statusOf(failing.id)).toBe("planned");
      const notices = await asAdmin(async (q) => (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'תזכורת המקדמה לא נשלחה'", [org])).rows);
      expect(notices.map((r) => r.user_id)).toEqual([rep.id]);
    } finally {
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        for (const t of bodies) await q("update public.message_templates set body = $2 where id = $1", [t.id, t.body]);
      });
    }
  });

  it("the sweep keeps the caller's lock_timeout", async () => {
    const kept = await asAdmin(async (q) => {
      await q("set local lock_timeout = '7s'");
      await q("select app.run_booking_deposit_sweep()");
      return (await q<{ t: string }>("select current_setting('lock_timeout') as t")).rows[0].t;
    });
    expect(kept).toBe("7s");
  });
});
