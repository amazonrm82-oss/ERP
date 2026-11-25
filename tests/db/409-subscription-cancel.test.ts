import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

// BIL-10 (owner, 24 November 2026, answer (494) ב): the owner cancels a paid subscription. Monthly and annual end at the
// end of the paid period with no refund; then 30 days read-only; then the business is closed ('cancelled') by the run's
// own step, with its own platform-log marks, so BIL-11 (behind its switch) can cover it. A hand change never counts.

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
const DAY = 86_400_000;

const staffIds: string[] = [];

// BIL-10 (021371): the rule of a business the cancel run closed, and billing's rules it changed; md5(pg_get_functiondef)
// without carriage returns. A change needs a fresh independent review.
const REVIEWED_MD5: Record<string, string> = {
  "app.billing_cancel_closed_since": "7c0679a8de6203d71a1d351d2fda525c",
  "app.billing_cancel_reopenable": "b89b0fcfec51aedc85947c3c95986351",
  "app.billing_org_open": "5a9dc54e080ecbb59ccbbe06868ed7eb",
  "app.billing_plan_change": "e9a2499d6f17f802a2225deeb17a105d",
};

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
    await q("update app.subscription_end_deletion_settings set enabled = false where id");
    await q("update app.subscription_end_deletions set closed_at = now(), closed_reason = 'switch_off' where closed_at is null");
  });
  await closePool();
});

/** A business with an owner, an admin and a member, on a paid period that ends in `endsInDays` days. */
async function paidOrg(label: string, endsInDays: number, cycle: "monthly" | "annual" = "monthly") {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  const member = await addMember(org, owner.id, "member", `${label}-member`);
  await asAdmin(async (q) => {
    await q("update public.organizations set status = 'active' where id = $1", [org]);
    await q(
      `update public.subscriptions
          set status = 'active', provider = 'fake', billing_cycle = $3::public.billing_cycle, seats = 3,
              current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 20),
              current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id) + $2::integer)
        where organization_id = $1`,
      [org, endsInDays, cycle],
    );
  });
  return { org, owner, admin, member };
}

const rpc = (u: U | { id: string }, fn: string, org: string) =>
  asUser(u.id, async (q) => (await q<{ r: Answer }>(`select public.${fn}($1) as r`, [org])).rows[0].r);
const schedule = (u: { id: string }, org: string) => rpc(u, "billing_cancel_schedule", org);
const withdraw = (u: { id: string }, org: string) => rpc(u, "billing_cancel_withdraw", org);
const summary = (u: { id: string }, org: string) => rpc(u, "billing_summary", org);
const hint = async (p: Promise<unknown>) => {
  const e = await pgError(p);
  return e.hint ?? e.code;
};

const run = (org: string, at: Date) =>
  asAdmin(async (q) => (await q<{ r: Answer }>("select app.run_billing_cancellations($1::timestamptz, 200, $2) as r", [at.toISOString(), org])).rows[0].r);

type Row = {
  id: number;
  period_end: Date;
  reminder_due: boolean;
  reminder_at: Date | null;
  read_only_at: Date | null;
  closes_at: Date | null;
  closed_at: Date | null;
  ended_at: Date | null;
  ended_reason: string | null;
};
const rowOf = (org: string) =>
  asAdmin(async (q) => (await q<Row>("select * from app.billing_cancellations where organization_id = $1 order by id desc limit 1", [org])).rows[0]);
const state = (org: string) =>
  asAdmin(
    async (q) =>
      (
        await q<{ org: string; sub: string; flag: boolean }>(
          "select o.status::text org, s.status::text sub, s.cancel_at_period_end flag from public.organizations o join public.subscriptions s on s.organization_id = o.id where o.id = $1",
          [org],
        )
      ).rows[0],
  );
/** The BIL-10 notices a user got, oldest first. */
const notices = (org: string, userId: string) =>
  asAdmin(async (q) =>
    (
      await q<{ title: string }>(
        `select title from public.notifications
          where organization_id = $1 and user_id = $2 and type = 'system'
            and (title like 'המנוי יבוטל ב-%' or title like 'תזכורת: המנוי יסתיים ב-%' or title = 'ביטול המנוי בוטל'
                 or title like 'בעוד שבוע הגישה לעסק תיסגר: %'
                 or title = 'המנוי הסתיים: העסק במצב קריאה בלבד' or title = 'הגישה לעסק נסגרה')
          order by created_at, id`,
        [org, userId],
      )
    ).rows.map((r) => r.title.replace(/\d\d\/\d\d\/\d{4}$/, "<date>")),
  );
const marks = (org: string) =>
  asAdmin(async (q) =>
    (
      await q<{ action: string; created_at: Date }>(
        "select action, created_at from app.platform_log where organization_id = $1 and action like 'billing.cancel%' order by created_at, id",
        [org],
      )
    ).rows,
  );
const noMoney = (org: string) =>
  asAdmin(async (q) => ({
    requests: Number((await q<{ n: string }>("select count(*) n from app.billing_requests where organization_id = $1", [org])).rows[0].n),
    invoices: Number((await q<{ n: string }>("select count(*) n from app.billing_invoices where organization_id = $1", [org])).rows[0].n),
  }));
const since = (org: string) =>
  asAdmin(async (q) => (await q<{ s: Date | null }>("select app.subscription_end_since($1) s", [org])).rows[0].s);

/** Schedules as the owner and runs the end of the period, the week's notice and the end of the 30 days. */
async function throughClosure(org: string, owner: U) {
  await schedule(owner, org);
  const row = await rowOf(org);
  await run(org, new Date(row.period_end.getTime() + 3_600_000));
  const ro = await rowOf(org);
  await run(org, new Date((ro.closes_at as Date).getTime() - 8 * DAY + 60_000));
  await run(org, new Date((ro.closes_at as Date).getTime() + 60_000));
  return rowOf(org);
}

/** A paid purchase through billing's own path (app.billing_apply_paid), as the worker's record would apply it. */
const payPurchase = (org: string) =>
  asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>(
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start,
                                           period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, finished_at)
         select s.organization_id, 'charge', 'purchase', 'paid', s.plan_key, 'monthly', 3, app.billing_today(s.organization_id),
                app.billing_today(s.organization_id) + 30, 10000, 1800, 1800, 11800, 'fake', now()
           from public.subscriptions s where s.organization_id = $1
         returning id`,
        [org],
      )
    ).rows[0].id;
    await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [id]);
  });

const bil11Row = (org: string) =>
  asAdmin(async (q) => {
    await q("update app.subscription_end_deletion_settings set enabled = true, enabled_at = now() where id");
    await q("select app.run_subscription_end_deletions(now(), 50, $1)", [org]);
    await q("update app.subscription_end_deletion_settings set enabled = false where id");
    return (await q<{ closed_reason: string | null }>("select closed_reason from app.subscription_end_deletions where organization_id = $1 order by id desc limit 1", [org])).rows[0];
  });

describe("BIL-10: cancelling a paid subscription", () => {
  let other: { org: string; owner: U };

  beforeAll(async () => {
    const made = await paidOrg("bil10-other", 12);
    other = { org: made.org, owner: made.owner };
  });

  it("only the business's own owner schedules or withdraws; admins and members are refused; other businesses learn nothing", async () => {
    const { org, admin, member } = await paidOrg("bil10-rights", 12);
    for (const u of [admin, member, other.owner]) {
      expect(await hint(schedule(u, org))).toBe("billing:owner");
      expect(await hint(withdraw(u, org))).toBe("billing:owner");
    }
    expect(await summary(other.owner, org)).toEqual({ allowed: false });
    expect(await summary(member, org)).toEqual({ allowed: false });
    // the admin reads the screen but may not cancel
    const s = await summary(admin, org);
    expect(s.can_cancel).toBe(false);
    expect(s.cancellation).toBeNull();
    expect(await rowOf(org)).toBeUndefined();
    expect((await state(org)).flag).toBe(false);
    // the functions are not open to anon
    const anonCan = await asAdmin(
      async (q) =>
        (await q<{ a: boolean }>("select has_function_privilege('anon', 'public.billing_cancel_schedule(uuid)', 'execute') a")).rows[0].a,
    );
    expect(anonCan).toBe(false);
  });

  it("refuses a business without a running paid period", async () => {
    const owner = await createUser("bil10-trial-owner");
    const org = await createOrg(owner.id, "עסק בניסיון");
    expect(await hint(schedule(owner, org))).toBe("billing:cancel_unpaid");
    expect((await summary(owner, org)).can_cancel).toBe(false);
  });

  it("schedules once with a notice to the owners only, and the owner withdraws before the end", async () => {
    const { org, owner, admin } = await paidOrg("bil10-schedule", 12, "annual");
    expect((await summary(owner, org)).can_cancel).toBe(true);
    const first = await schedule(owner, org);
    expect(first.status).toBe("scheduled");
    const again = await schedule(owner, org);
    expect(again).toMatchObject({ status: "scheduled", already: true });
    expect((await state(org)).flag).toBe(true);
    expect(await notices(org, owner.id)).toEqual(["המנוי יבוטל ב-<date>"]);
    expect(await notices(org, admin.id)).toEqual([]);
    const s = await summary(owner, org);
    expect(s.can_cancel).toBe(false);
    expect(s.cancellation).toMatchObject({ state: "scheduled", automatic: true, can_withdraw: true, closes_on: null });
    expect((s.cancellation as Answer).period_end).toBe((s.subscription as Answer).period_end);
    // the admin sees it but cannot withdraw
    expect(((await summary(admin, org)).cancellation as Answer).can_withdraw).toBe(false);

    expect(await withdraw(owner, org)).toEqual({ status: "withdrawn" });
    expect((await state(org)).flag).toBe(false);
    expect(await rowOf(org)).toMatchObject({ ended_reason: "withdrawn" });
    expect(await withdraw(owner, org)).toEqual({ status: "none" });
    expect((await summary(owner, org)).cancellation).toBeNull();
    // a withdrawn cancel never moves; the business stays active
    await run(org, new Date(Date.now() + 400 * DAY));
    expect(await state(org)).toMatchObject({ org: "active", sub: "active" });
    // and the owner may cancel again
    expect((await schedule(owner, org)).status).toBe("scheduled");
    expect(await notices(org, owner.id)).toEqual(["המנוי יבוטל ב-<date>", "ביטול המנוי בוטל", "המנוי יבוטל ב-<date>"]);
    expect(await noMoney(org)).toEqual({ requests: 0, invoices: 0 });
  });

  it("reminds once a week before the end, but not when the cancel came later than that", async () => {
    const { org, owner } = await paidOrg("bil10-remind", 12);
    await schedule(owner, org);
    let row = await rowOf(org);
    expect(row.reminder_due).toBe(true);
    expect(await run(org, new Date())).toMatchObject({ reminders: 0 });
    const at = new Date(row.period_end.getTime() - 6 * DAY);
    expect(await run(org, at)).toMatchObject({ reminders: 1, read_only: 0 });
    expect(await run(org, new Date(at.getTime() + DAY))).toMatchObject({ reminders: 0 });
    row = await rowOf(org);
    expect(row.reminder_at).not.toBeNull();
    expect(await notices(org, owner.id)).toEqual(["המנוי יבוטל ב-<date>", "תזכורת: המנוי יסתיים ב-<date>"]);

    const late = await paidOrg("bil10-late", 3);
    await schedule(late.owner, late.org);
    expect((await rowOf(late.org)).reminder_due).toBe(false);
    const lateRow = await rowOf(late.org);
    expect(await run(late.org, new Date(lateRow.period_end.getTime() - DAY))).toMatchObject({ reminders: 0 });
    expect(await notices(late.org, late.owner.id)).toEqual(["המנוי יבוטל ב-<date>"]);
  });

  it("at the end of the period: read-only for 30 days, with its own mark at the same moment; no refund", async () => {
    const { org, owner, admin } = await paidOrg("bil10-end", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    // nothing before the end
    // a minute before the end the week's reminder is due (made 12 days ahead), but nothing moves
    expect(await run(org, new Date(row.period_end.getTime() - 60_000))).toMatchObject({ read_only: 0, reminders: 1 });
    expect((await state(org)).org).toBe("active");

    const at = new Date(row.period_end.getTime() + 3_600_000);
    expect(await run(org, at)).toMatchObject({ read_only: 1 });
    const ro = await rowOf(org);
    expect(await state(org)).toEqual({ org: "read_only", sub: "cancelled", flag: true });
    expect(ro.read_only_at).not.toBeNull();
    // 30 local days after the end's day
    expect(Math.round(((ro.closes_at as Date).getTime() - row.period_end.getTime()) / DAY)).toBe(30);
    const m = await marks(org);
    expect(m.map((x) => x.action)).toEqual(["billing.cancel_read_only"]);
    expect(m[0].created_at.getTime()).toBe((ro.read_only_at as Date).getTime());
    // once: a second run does nothing
    expect(await run(org, new Date(at.getTime() + DAY))).toMatchObject({ read_only: 0, closed: 0 });
    expect(await notices(org, owner.id)).toEqual(["המנוי יבוטל ב-<date>", "תזכורת: המנוי יסתיים ב-<date>", "המנוי הסתיים: העסק במצב קריאה בלבד"]);
    expect(await notices(org, admin.id)).toEqual([]);

    // the period ended: nothing to withdraw; the owner may buy again (a purchase)
    expect(await hint(withdraw(owner, org))).toBe("billing:cancel_ended");
    const s = await summary(owner, org);
    expect(s.cancellation).toMatchObject({ state: "read_only", can_withdraw: false });
    expect((s.cancellation as Answer).closes_on).toBeTruthy();
    const plan = await asAdmin(async (q) => (await q<{ p: string }>("select plan_key p from public.subscriptions where organization_id = $1", [org])).rows[0].p);
    const quote = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.billing_quote($1, $2, 'monthly', 3) r", [org, plan])).rows[0].r);
    expect(quote).toMatchObject({ allowed: true, action: "purchase" });
    expect(await noMoney(org)).toEqual({ requests: 0, invoices: 0 });
  });

  it("after 30 days the business is closed (cancelled) with its own mark, and BIL-11 covers it while its switch is on", async () => {
    const { org, owner } = await paidOrg("bil10-closed", 12);
    const closed = await throughClosure(org, owner);
    expect(await state(org)).toMatchObject({ org: "cancelled", sub: "cancelled" });
    expect(closed.closed_at).not.toBeNull();
    expect(closed.ended_at).toBeNull();
    const m = await marks(org);
    expect(m.map((x) => x.action)).toEqual(["billing.cancel_read_only", "billing.cancel_closed"]);
    expect(m[1].created_at.getTime()).toBe((closed.closed_at as Date).getTime());
    // the run went straight to the end, so the week's reminder was not sent late; the closure's notice came a week before
    expect(await notices(org, owner.id)).toEqual([
      "המנוי יבוטל ב-<date>",
      "המנוי הסתיים: העסק במצב קריאה בלבד",
      "בעוד שבוע הגישה לעסק תיסגר: <date>",
      "הגישה לעסק נסגרה",
    ]);
    // once
    expect(await run(org, new Date(Date.now() + 400 * DAY))).toMatchObject({ closed: 0, read_only: 0 });
    expect((await notices(org, owner.id)).length).toBe(4);
    expect(await noMoney(org)).toEqual({ requests: 0, invoices: 0 });
    // the owner keeps reading the plan screen
    expect((await summary(owner, org)).cancellation).toMatchObject({ state: "closed", can_withdraw: false });

    // BIL-11: the end is the closure
    expect((await since(org))?.getTime()).toBe((closed.closed_at as Date).getTime());
    const bil11 = await asAdmin(async (q) => {
      await q("update app.subscription_end_deletion_settings set enabled = true, enabled_at = now() where id");
      await q("select app.run_subscription_end_deletions(now(), 50, $1)", [org]);
      const r = (await q<{ ended_at: Date; closed_at: Date | null }>("select ended_at, closed_at from app.subscription_end_deletions where organization_id = $1", [org])).rows;
      await q("update app.subscription_end_deletion_settings set enabled = false where id");
      await q("update app.subscription_end_deletions set closed_at = now(), closed_reason = 'switch_off' where closed_at is null");
      return r;
    });
    expect(bil11.length).toBe(1);
    expect(bil11[0].ended_at.getTime()).toBe((closed.closed_at as Date).getTime());
    expect(bil11[0].closed_at).toBeNull();
  });

  it("a hand change never counts for BIL-11, and a staff touch after the closure takes it out", async () => {
    // cancelled by hand: no mark
    const hand = await paidOrg("bil10-hand", 12);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [hand.org]));
    expect(await since(hand.org)).toBeNull();

    // a mark written by hand without the run's row is not enough
    await asAdmin((q) => q("insert into app.platform_log (actor_id, action, organization_id, details) values (null, 'billing.cancel_closed', $1, '{}')", [hand.org]));
    expect(await since(hand.org)).toBeNull();

    // closed by the run, then staff set the status by hand (logged)
    const logged = await paidOrg("bil10-logged", 12);
    await throughClosure(logged.org, logged.owner);
    expect(await since(logged.org)).not.toBeNull();
    await asAdmin((q) => q("insert into app.platform_log (actor_id, action, organization_id, details) values (null, 'organization.status', $1, '{}')", [logged.org]));
    expect(await since(logged.org)).toBeNull();

    // closed by the run, then a hand assignment
    const assigned = await paidOrg("bil10-assigned", 12);
    await throughClosure(assigned.org, assigned.owner);
    await asAdmin((q) => q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now(), 'status') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [assigned.org]));
    expect(await since(assigned.org)).toBeNull();

    // closed by the run, then opened and closed again by hand (unlogged): the status change ends the run's row
    const reopened = await paidOrg("bil10-reopened", 12);
    await throughClosure(reopened.org, reopened.owner);
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'active' where id = $1", [reopened.org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [reopened.org]);
    });
    expect(await rowOf(reopened.org)).toMatchObject({ ended_reason: "status_changed" });
    expect(await since(reopened.org)).toBeNull();
  });

  it("staff's hand assignment or status change stops the automatic steps", async () => {
    const a = await paidOrg("bil10-staff-assign", 12);
    await schedule(a.owner, a.org);
    await asAdmin((q) => q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now(), 'subscription') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [a.org]));
    const row = await rowOf(a.org);
    expect(await run(a.org, new Date(row.period_end.getTime() + 3_600_000))).toMatchObject({ stopped: 1, read_only: 0 });
    expect(await rowOf(a.org)).toMatchObject({ ended_reason: "staff" });
    expect((await state(a.org)).org).toBe("active");
    expect((await marks(a.org)).map((x) => x.action)).toEqual(["billing.cancel_stopped"]);

    // during the read-only days staff set the status: the trigger ends the row, nothing closes it later
    const b = await paidOrg("bil10-staff-status", 12);
    await schedule(b.owner, b.org);
    const rb = await rowOf(b.org);
    await run(b.org, new Date(rb.period_end.getTime() + 3_600_000));
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [b.org]));
    expect(await rowOf(b.org)).toMatchObject({ ended_reason: "status_changed" });
    expect(await run(b.org, new Date(Date.now() + 400 * DAY))).toMatchObject({ closed: 0 });
    expect((await state(b.org)).org).toBe("suspended");
  });

  it("paying again during the read-only days reopens through billing's own rule and ends the cancel", async () => {
    const { org, owner } = await paidOrg("bil10-pay", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    await run(org, new Date(row.period_end.getTime() + 3_600_000));
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.billing_reopenable($1) r", [org])).rows[0].r)).toBe(true);
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.billing_reopen($1) r", [org])).rows[0].r)).toBe(true);
    expect((await state(org)).org).toBe("active");
    expect(await rowOf(org)).toMatchObject({ ended_reason: "reopened" });
    expect(await run(org, new Date(Date.now() + 400 * DAY))).toMatchObject({ closed: 0, read_only: 0 });
    expect((await state(org)).org).toBe("active");
  });

  it("a run for one business never touches another's cancel", async () => {
    const a = await paidOrg("bil10-iso-a", 12);
    await schedule(a.owner, a.org);
    await schedule(other.owner, other.org);
    const ra = await rowOf(a.org);
    await run(a.org, new Date(ra.period_end.getTime() + 3_600_000));
    expect((await state(a.org)).org).toBe("read_only");
    expect(await state(other.org)).toMatchObject({ org: "active", sub: "active", flag: true });
    expect((await rowOf(other.org)).read_only_at).toBeNull();
    // the other owner's screen shows only their own cancel
    expect(((await summary(other.owner, other.org)).cancellation as Answer).state).toBe("scheduled");
  });

  it("(503) scheduling a cancel drops a scheduled change, and the notice says so", async () => {
    const { org, owner } = await paidOrg("bil10-drop", 12);
    await asAdmin((q) => q("insert into app.billing_accounts (organization_id, next_seats, next_set_at) values ($1, 2, now()) on conflict (organization_id) do update set next_seats = 2, next_set_at = now()", [org]));
    expect((await summary(owner, org)).next).not.toBeNull();
    expect(await schedule(owner, org)).toMatchObject({ status: "scheduled", change_dropped: true });
    expect((await summary(owner, org)).next).toBeNull();
    const body = await asAdmin(async (q) => (await q<{ body: string }>("select body from public.notifications where organization_id = $1 and user_id = $2 and title like 'המנוי יבוטל ב-%'", [org, owner.id])).rows[0].body);
    expect(body).toContain("השינוי שתוכנן בחבילה למחזור הבא בוטל");
  });

  it("(504) while a cancel is scheduled no change is quoted or made, and no cancel is made while a charge is open", async () => {
    const { org, owner } = await paidOrg("bil10-nochange", 12);
    const plan = await asAdmin(async (q) => (await q<{ p: string }>("select plan_key p from public.subscriptions where organization_id = $1", [org])).rows[0].p);
    // an open charge first: the cancel waits
    await asAdmin((q) =>
      q(
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start,
                                           period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
         values ($1, 'charge', 'seats', 'pending', $2, 'monthly', 4, current_date, current_date + 10, 100, 1800, 18, 118, 'fake')`,
        [org, plan],
      ),
    );
    expect(await hint(schedule(owner, org))).toBe("billing:busy");
    await asAdmin((q) => q("update app.billing_requests set status = 'failed', finished_at = now() where organization_id = $1", [org]));
    await schedule(owner, org);
    const quote = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.billing_quote($1, $2, 'monthly', 5) r", [org, plan])).rows[0].r);
    expect(quote).toMatchObject({ allowed: true, refused: "billing:cancel_scheduled" });
    expect(
      await hint(asUser(owner.id, (q) => q("select public.billing_change_begin($1, gen_random_uuid(), $2, 'monthly', 5, 0)", [org, plan]))),
    ).toBe("billing:cancel_scheduled");
    // after withdrawing, the change is quoted again
    await withdraw(owner, org);
    const again = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.billing_quote($1, $2, 'monthly', 5) r", [org, plan])).rows[0].r);
    expect(again.refused).toBeUndefined();
  });

  it("(506) the week's notice before the closure comes once; a late run sends it first and moves the closure", async () => {
    const { org, owner } = await paidOrg("bil10-late-close", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    await run(org, new Date(row.period_end.getTime() + 3_600_000));
    const ro = await rowOf(org);
    // the job was down until after the closure day: the notice first, the closure a week later
    const late = new Date((ro.closes_at as Date).getTime() + DAY);
    expect(await run(org, late)).toMatchObject({ reminders: 1, closed: 0 });
    const warned = await rowOf(org);
    // L3: the start of the local day today + 8 (7 full days after the notice's day)
    const expected = await asAdmin(async (q) => (await q<{ t: Date }>("select app.billing_day_start($1, app.billing_day_of($1, $2::timestamptz) + 8) t", [org, late.toISOString()])).rows[0].t);
    expect((warned.closes_at as Date).getTime()).toBe(expected.getTime());
    expect(await run(org, new Date(late.getTime() + DAY))).toMatchObject({ reminders: 0, closed: 0 });
    expect((await state(org)).org).toBe("read_only");
    expect(await run(org, new Date((warned.closes_at as Date).getTime() + 60_000))).toMatchObject({ closed: 1 });
    expect((await notices(org, owner.id)).filter((t) => t.startsWith("בעוד שבוע")).length).toBe(1);
  });

  it("M1/M2: BIL-11 counts staff touches from scheduled_at; one before the owner's cancel does not exclude it", async () => {
    // before the cancel: still the owner's own
    const before = await paidOrg("bil10-before", 12);
    await asAdmin((q) => q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now() - interval '1 day', 'subscription') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [before.org]));
    await asAdmin((q) => q("insert into app.platform_log (actor_id, action, organization_id, details, created_at) values (null, 'organization.status', $1, '{}', now() - interval '1 day')", [before.org]));
    const closedBefore = await throughClosure(before.org, before.owner);
    expect(closedBefore.closed_at).not.toBeNull();
    expect((await since(before.org))?.getTime()).toBe((closedBefore.closed_at as Date).getTime());

    // between scheduled_at and closed_at (written afterwards with that date): not covered
    for (const kind of ["assignment", "log"] as const) {
      const made = await paidOrg(`bil10-between-${kind}`, 12);
      const closed = await throughClosure(made.org, made.owner);
      expect(await since(made.org)).not.toBeNull();
      const between = (await asAdmin(async (q) => (await q<{ ts: Date }>("select scheduled_at + interval '1 minute' ts from app.billing_cancellations where id = $1", [closed.id])).rows[0].ts));
      await asAdmin((q) =>
        kind === "assignment"
          ? q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, $2, 'status') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [made.org, between])
          : q("insert into app.platform_log (actor_id, action, organization_id, details, created_at) values (null, 'organization.status', $1, '{}', $2)", [made.org, between]),
      );
      expect(await since(made.org)).toBeNull();
      expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.billing_reopenable($1) r", [made.org])).rows[0].r)).toBe(false);
    }
  });

  it("(L5) a paid purchase during the read-only days opens the business through billing's path and clears the flag", async () => {
    const { org, owner } = await paidOrg("bil10-buy-ro", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    await run(org, new Date(row.period_end.getTime() + 3_600_000));
    expect(await state(org)).toEqual({ org: "read_only", sub: "cancelled", flag: true });
    await payPurchase(org);
    expect(await state(org)).toEqual({ org: "active", sub: "active", flag: false });
    expect(await rowOf(org)).toMatchObject({ ended_reason: "reopened" });
    expect((await summary(owner, org)).cancellation).toBeNull();
  });

  it("(505) the owner pays to reopen a business the run closed; its BIL-11 row closes; a hand-cancelled business cannot", async () => {
    const { org, owner } = await paidOrg("bil10-buy-closed", 12);
    await throughClosure(org, owner);
    expect(await bil11Row(org)).toMatchObject({ closed_reason: null });
    const s = await summary(owner, org);
    expect(s.open).toBe(true);
    const plan = await asAdmin(async (q) => (await q<{ p: string }>("select plan_key p from public.subscriptions where organization_id = $1", [org])).rows[0].p);
    const quote = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.billing_quote($1, $2, 'monthly', 3) r", [org, plan])).rows[0].r);
    expect(quote).toMatchObject({ allowed: true, action: "purchase" });
    await payPurchase(org);
    expect(await state(org)).toEqual({ org: "active", sub: "active", flag: false });
    expect(await rowOf(org)).toMatchObject({ ended_reason: "reopened" });
    // M-A: the payment does not touch BIL-11's row; BIL-11's own next run closes it 'reopened' and deletes nothing
    expect(
      await asAdmin(async (q) => (await q<{ closed_reason: string | null }>("select closed_reason from app.subscription_end_deletions where organization_id = $1 order by id desc limit 1", [org])).rows[0].closed_reason),
    ).toBeNull();
    expect(await since(org)).toBeNull();
    expect(await bil11Row(org)).toMatchObject({ closed_reason: "reopened" });
    expect(await asAdmin(async (q) => (await q("select 1 from public.organizations where id = $1 and deleted_at is null", [org])).rowCount)).toBe(1);
    expect((await marks(org)).map((m) => m.action)).toEqual(["billing.cancel_read_only", "billing.cancel_closed"]);

    // cancelled by staff's hand: no payment opens it
    const hand = await paidOrg("bil10-buy-hand", 12);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [hand.org]));
    expect(await hint(asUser(hand.owner.id, (q) => q("select public.billing_change_begin($1, gen_random_uuid(), $2, 'monthly', 3, 0)", [hand.org, plan])))).toBe("billing:closed");
    expect((await summary(hand.owner, hand.org)).open).toBe(false);
    await payPurchase(hand.org);
    expect((await state(hand.org)).org).toBe("cancelled");
  });

  it("(M3) a stopped cancel keeps the flag and is shown to platform finance as needing care", async () => {
    const finance = await createUser("bil10-finance");
    staffIds.push(finance.id);
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'finance') on conflict (user_id) do update set role = excluded.role", [finance.id]));
    const stopped = await paidOrg("bil10-m3-stopped", 12);
    await schedule(stopped.owner, stopped.org);
    await asAdmin((q) => q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now(), 'subscription') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [stopped.org]));
    const row = await rowOf(stopped.org);
    await run(stopped.org, new Date(row.period_end.getTime() + 3_600_000));
    expect(await state(stopped.org)).toMatchObject({ org: "active", flag: true });
    const live = await paidOrg("bil10-m3-live", 12);
    await schedule(live.owner, live.org);
    // the screen lists businesses with a billing account
    await asAdmin(async (q) => {
      for (const o of [stopped.org, live.org]) await q("insert into app.billing_accounts (organization_id) values ($1) on conflict do nothing", [o]);
    });
    const list = await asMfaUser(finance.id, async (q) => (await q<{ r: { items: Answer[] } }>("select public.platform_billing_businesses('cancel_stopped', 500) r")).rows[0].r);
    const ids = list.items.map((i) => i.organization_id);
    expect(ids).toContain(stopped.org);
    expect(ids).not.toContain(live.org);
    const attention = await asMfaUser(finance.id, async (q) => (await q<{ r: { items: Answer[] } }>("select public.platform_billing_businesses('attention', 500) r")).rows[0].r);
    expect(attention.items.find((i) => i.organization_id === stopped.org)).toMatchObject({ cancel_stopped: true });
  });

  it("(L1) a deleted business's row is never picked", async () => {
    const { org, owner } = await paidOrg("bil10-deleted", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [org]));
    expect(await run(org, new Date(row.period_end.getTime() + 3_600_000))).toMatchObject({ read_only: 0, stopped: 0, skipped: 0, failed: 0 });
    expect((await rowOf(org)).read_only_at).toBeNull();
  });

  it("(M-B) BIL-11's notice tells a business BIL-10 closed to pay on the plan screen, and others to contact support", async () => {
    const closed = await paidOrg("bil10-notify-closed", 12);
    await throughClosure(closed.org, closed.owner);
    const hand = await paidOrg("bil10-notify-hand", 12);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [hand.org]));
    const body = (org: string, userId: string) =>
      asAdmin(async (q) => {
        await q("select app.subscription_end_notify($1, 30, now() + interval '30 days')", [org]);
        return (await q<{ body: string }>("select body from public.notifications where organization_id = $1 and user_id = $2 and title like 'העסק יימחק ב-%' order by created_at desc limit 1", [org, userId])).rows[0].body;
      });
    const paid = await body(closed.org, closed.owner.id);
    expect(paid).toContain("בחרו חבילה ושלמו עליה במסך החבילה");
    expect(paid).not.toContain("פנו לתמיכה");
    expect(await body(hand.org, hand.owner.id)).toContain("פנו לתמיכה");
  });

  it("RVW-139: the run's closure keeps the SMS balance, a reopen finds it; a hand cancel and a deletion still clear it", async () => {
    const balance = (org: string) =>
      asAdmin(async (q) => (await q<{ b: number }>("select balance b from app.sms_balances where organization_id = $1", [org])).rows[0]?.b ?? 0);
    const load = (org: string) => asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [org]));
    const { org, owner } = await paidOrg("rvw139-closed", 12);
    await load(org);
    await throughClosure(org, owner);
    expect((await state(org)).org).toBe("cancelled");
    expect(await balance(org)).toBe(300);
    await payPurchase(org);
    expect((await state(org)).org).toBe("active");
    expect(await balance(org)).toBe(300);

    // a hand move to cancelled (staff) clears it, as before (owner (439) א)
    const hand = await paidOrg("rvw139-hand", 12);
    await load(hand.org);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [hand.org]));
    expect(await balance(hand.org)).toBe(0);
    // the setting naming another business never spares this one
    const other = await paidOrg("rvw139-other", 12);
    await load(other.org);
    await asAdmin(async (q) => {
      await q("select set_config('app.billing_cancel_step', $1, true)", [org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [other.org]);
    });
    expect(await balance(other.org)).toBe(0);
    // a business the run closed loses it when it is deleted
    const gone = await paidOrg("rvw139-deleted", 12);
    await load(gone.org);
    await throughClosure(gone.org, gone.owner);
    expect(await balance(gone.org)).toBe(300);
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [gone.org]));
    expect(await balance(gone.org)).toBe(0);
  });

  it("(L6) a BIL-10-closed business with ADM-03's deletion pending cannot pay to reopen", async () => {
    const { org, owner } = await paidOrg("bil10-adm03", 12);
    await throughClosure(org, owner);
    const plan = await asAdmin(async (q) => (await q<{ p: string }>("select plan_key p from public.subscriptions where organization_id = $1", [org])).rows[0].p);
    await asAdmin((q) => q("insert into app.org_deletions (organization_id, requested_by, confirmed_at, scheduled_for) values ($1, $2, now(), now() + interval '7 days')", [org, owner.id]));
    const facts = await asAdmin(async (q) => (await q<{ open: boolean; re: boolean }>("select app.billing_org_open($1) open, app.billing_reopenable($1) re", [org])).rows[0]);
    expect(facts).toEqual({ open: false, re: false });
    expect(await hint(asUser(owner.id, (q) => q("select public.billing_change_begin($1, gen_random_uuid(), $2, 'monthly', 3, 0)", [org, plan])))).toBe("billing:closed");
    await payPurchase(org);
    expect((await state(org)).org).toBe("cancelled");
    await asAdmin((q) => q("update app.org_deletions set cancelled_at = now() where organization_id = $1 and cancelled_at is null", [org]));
  });

  it("(L6) a staff touch or a status round-trip after the closure, or a forged closure without the mark, never reopens by paying", async () => {
    const plans = async (org: string) => (await asAdmin(async (q) => (await q<{ p: string }>("select plan_key p from public.subscriptions where organization_id = $1", [org])).rows[0].p));
    const refused = async (org: string, owner: U) => {
      expect(await asAdmin(async (q) => (await q<{ re: boolean; open: boolean }>("select app.billing_reopenable($1) re, app.billing_org_open($1) open", [org])).rows[0])).toEqual({ re: false, open: false });
      const p = await plans(org);
      expect(await hint(asUser(owner.id, (q) => q("select public.billing_change_begin($1, gen_random_uuid(), $2, 'monthly', 3, 0)", [org, p])))).toBe("billing:closed");
      await payPurchase(org);
      expect((await state(org)).org).toBe("cancelled");
    };

    const touched = await paidOrg("bil10-l6-assign", 12);
    await throughClosure(touched.org, touched.owner);
    await asAdmin((q) => q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now(), 'subscription') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [touched.org]));
    await refused(touched.org, touched.owner);

    const logged = await paidOrg("bil10-l6-log", 12);
    await throughClosure(logged.org, logged.owner);
    await asAdmin((q) => q("insert into app.platform_log (actor_id, action, organization_id, details) values (null, 'organization.status', $1, '{}')", [logged.org]));
    await refused(logged.org, logged.owner);

    const round = await paidOrg("bil10-l6-round", 12);
    await throughClosure(round.org, round.owner);
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'active' where id = $1", [round.org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [round.org]);
    });
    expect(await rowOf(round.org)).toMatchObject({ ended_reason: "status_changed" });
    await refused(round.org, round.owner);

    // a row with closed_at but no mark of the run (written by hand)
    const forged = await paidOrg("bil10-l6-forged", 12);
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'cancelled' where id = $1", [forged.org]);
      await q(
        `insert into app.billing_cancellations (organization_id, scheduled_at, period_end, read_only_at, closes_at, closed_at)
         values ($1, now() - interval '40 days', now() - interval '31 days', now() - interval '31 days', now() - interval '1 day', now())`,
        [forged.org],
      );
    });
    await refused(forged.org, forged.owner);
  });

  it("(L5) only billing_reopen's own change counts 'reopened'; a staff change from read-only to active is 'status_changed'", async () => {
    const { org, owner } = await paidOrg("bil10-label", 12);
    await schedule(owner, org);
    const row = await rowOf(org);
    await run(org, new Date(row.period_end.getTime() + 3_600_000));
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    expect(await rowOf(org)).toMatchObject({ ended_reason: "status_changed" });
  });

  it("pins the reviewed BIL-10 rules (a change needs a fresh review)", async () => {
    const rows = await asAdmin((q) =>
      q<{ f: string; md5: string }>(
        `select n.nspname || '.' || p.proname as f, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'app' and p.proname in ('billing_cancel_closed_since', 'billing_cancel_reopenable', 'billing_org_open', 'billing_plan_change')`,
      ),
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.f, r.md5]))).toEqual(REVIEWED_MD5);
  });
});
