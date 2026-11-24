import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

// BIL-10 (owner, 24 November 2026, answer (494) ב): the owner cancels a paid subscription. Monthly and annual end at the
// end of the paid period with no refund; then 30 days read-only; then the business is closed ('cancelled') by the run's
// own step, with its own platform-log marks, so BIL-11 (behind its switch) can cover it. A hand change never counts.

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
const DAY = 86_400_000;

afterAll(async () => {
  await asAdmin(async (q) => {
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
                 or title = 'המנוי הסתיים: העסק במצב קריאה בלבד' or title = 'הגישה לעסק נסגרה')
          order by created_at, id`,
        [org, userId],
      )
    ).rows.map((r) => r.title.replace(/ב-\d\d\/\d\d\/\d{4}$/, "ב-<date>")),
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

/** Schedules as the owner and runs the end of the period and the 30 days. */
async function throughClosure(org: string, owner: U) {
  await schedule(owner, org);
  const row = await rowOf(org);
  await run(org, new Date(row.period_end.getTime() + 3_600_000));
  const ro = await rowOf(org);
  await run(org, new Date((ro.closes_at as Date).getTime() + 60_000));
  return rowOf(org);
}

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
    // the run went straight to the end, so the week's reminder was not sent late
    expect(await notices(org, owner.id)).toEqual([
      "המנוי יבוטל ב-<date>",
      "המנוי הסתיים: העסק במצב קריאה בלבד",
      "הגישה לעסק נסגרה",
    ]);
    // once
    expect(await run(org, new Date(Date.now() + 400 * DAY))).toMatchObject({ closed: 0, read_only: 0 });
    expect((await notices(org, owner.id)).length).toBe(3);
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
});
