import { afterAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type Answer = Record<string, unknown>;
const DAY = 86_400_000;

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const orgStatus = (o: string) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [o])).s);

// An active paid business with its owner (and an admin)
async function paidOrg(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
  return { owner, admin, org };
}

// ---------------------------------------------------------------------------------------------------------------------
// BIL-09 (owner (511) א): a business billing made read-only after the third failed try is suspended 30 days later
// ---------------------------------------------------------------------------------------------------------------------
describe("BIL-09: suspended 30 days after billing made the business read-only (021383)", () => {
  /** billing_close_for_payment's marks, `daysAgo` days back: read-only, payment_closed_at and 'billing.read_only' at one time. */
  const closeForPayment = (org: string, daysAgo: number, action = "billing.read_only") =>
    asAdmin(async (q) => {
      const at = new Date(Date.now() - daysAgo * DAY).toISOString();
      await q("update public.organizations set status = 'read_only' where id = $1", [org]);
      await q(
        `insert into app.billing_accounts (organization_id, payment_closed_at) values ($1, $2)
         on conflict (organization_id) do update set payment_closed_at = excluded.payment_closed_at`,
        [org, at],
      );
      await q("insert into app.platform_log (actor_id, action, organization_id, details, created_at) values (null, $2, $1, '{}', $3)", [org, action, at]);
      return at;
    });
  const run = (org: string, at = new Date()) =>
    asAdmin(async (q) => (await one<{ r: Answer }>(q, "select app.run_billing_unpaid_suspensions($1::timestamptz, 200, $2) as r", [at.toISOString(), org])).r);
  type Row = { read_only_at: Date; suspend_at: Date; notice_at: Date | null; suspend_done_at: Date | null; ended_reason: string | null };
  const rowOf = (org: string) =>
    asAdmin(async (q) => (await q<Row>("select * from app.billing_unpaid_suspensions where organization_id = $1 order by id desc limit 1", [org])).rows[0]);
  const endSince = (org: string) => asAdmin(async (q) => (await one<{ v: Date | null }>(q, "select app.subscription_end_since($1) as v", [org])).v);
  const notices = (org: string, user: string, title: string) =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title like $3", [org, user, title]));

  it("tells the owners a week before, then suspends with its own mark; BIL-11 covers it and paying reopens it", async () => {
    const { owner, admin, org } = await paidOrg("bil09a");
    const readOnlyAt = await closeForPayment(org, 31);
    // the first run opens the row; the suspension day had passed, so the week's notice moves it to today + 8
    const first = await run(org);
    expect(first).toMatchObject({ opened: 1, notices: 1, suspended: 0 });
    let row = await rowOf(org);
    expect(row.read_only_at.toISOString()).toBe(readOnlyAt);
    expect(row.notice_at).not.toBeNull();
    expect(row.suspend_at.getTime()).toBeGreaterThan(Date.now() + 7 * DAY);
    expect(await notices(org, owner.id, "בעוד שבוע הגישה לעסק תיסגר%")).toBe(1);
    // only the owners are told
    expect(await notices(org, admin.id, "בעוד שבוע%")).toBe(0);
    // nothing more until the day
    expect(await run(org)).toMatchObject({ notices: 0, suspended: 0 });
    expect(await orgStatus(org)).toBe("read_only");
    expect(await endSince(org)).toBeNull();

    const suspended = await run(org, new Date(Date.now() + 9 * DAY));
    expect(suspended).toMatchObject({ suspended: 1 });
    expect(await orgStatus(org)).toBe("suspended");
    row = await rowOf(org);
    expect(row.suspend_done_at).not.toBeNull();
    const marks = await asAdmin(async (q) =>
      one<{ log: number; susp: number }>(
        q,
        `select (select count(*)::int from app.platform_log l where l.organization_id = r.organization_id and l.action = 'billing.unpaid_suspended' and l.created_at = r.suspend_done_at) as log,
                (select count(*)::int from app.org_suspensions s where s.organization_id = r.organization_id and s.ended_at is null and s.suspended_at = r.suspend_done_at) as susp
           from app.billing_unpaid_suspensions r where r.organization_id = $1 and r.suspend_done_at is not null`,
        [org],
      ),
    );
    expect(marks).toEqual({ log: 1, susp: 1 });
    expect(await notices(org, owner.id, "הגישה לעסק נסגרה")).toBe(1);
    // BIL-11 counts it from the suspension
    expect((await endSince(org))?.toISOString()).toBe(row.suspend_done_at?.toISOString());
    // paying reopens it (billing_reopen's own rules, unchanged)
    expect(await asAdmin(async (q) => (await one<{ v: boolean }>(q, "select app.billing_reopenable($1) as v", [org])).v)).toBe(true);
    await asAdmin((q) => q("select app.billing_reopen($1)", [org]));
    expect(await orgStatus(org)).toBe("active");
    await run(org);
    expect((await rowOf(org)).ended_reason).toBe("paid");
    expect(await endSince(org)).toBeNull();
  });

  it("BIL-11 covers a cancellation BIL-09's run made of such a suspension", async () => {
    const { org } = await paidOrg("bil09b");
    await closeForPayment(org, 40);
    await run(org);
    await run(org, new Date(Date.now() + 9 * DAY));
    expect(await orgStatus(org)).toBe("suspended");
    const at = (await rowOf(org)).suspend_done_at;
    await asAdmin(async (q) => {
      await q("update app.org_suspensions set cancelled_at = now() where organization_id = $1 and ended_at is null", [org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [org]);
      await q("insert into app.platform_log (actor_id, action, organization_id, details) values (null, 'suspension.cancelled', $1, '{}')", [org]);
    });
    expect((await endSince(org))?.toISOString()).toBe(at?.toISOString());
  });

  it("a staff touch from the read-only moment on keeps the business with staff", async () => {
    const { org } = await paidOrg("bil09c");
    await closeForPayment(org, 31);
    await asAdmin((q) => q("insert into app.platform_log (actor_id, action, organization_id, details, created_at) values (null, 'organization.status', $1, '{}', now() - interval '20 days')", [org]));
    expect(await run(org)).toMatchObject({ opened: 0 });
    expect(await rowOf(org)).toBeUndefined();

    // a touch after the row was opened ends it; and one after the suspension keeps BIL-11 away
    const other = await paidOrg("bil09d");
    await closeForPayment(other.org, 31);
    await run(other.org);
    await run(other.org, new Date(Date.now() + 9 * DAY));
    expect(await orgStatus(other.org)).toBe("suspended");
    expect(await endSince(other.org)).not.toBeNull();
    await asAdmin((q) =>
      q("insert into app.platform_assignments (organization_id, kind) values ($1, 'subscription') on conflict (organization_id) do update set assigned_at = now()", [other.org]),
    );
    expect(await endSince(other.org)).toBeNull();
    await run(other.org);
    expect((await rowOf(other.org)).ended_reason).toBe("staff");
  });

  it("never covers BIL-10's read-only, a hand read-only or a business with no closure mark", async () => {
    const a = await paidOrg("bil09e");
    await closeForPayment(a.org, 31, "billing.cancel_read_only");
    const b = await paidOrg("bil09f");
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [b.org]));
    expect(await run(a.org)).toMatchObject({ opened: 0 });
    expect(await run(b.org)).toMatchObject({ opened: 0 });
    expect(await orgStatus(a.org)).toBe("read_only");
  });

  it("review 8: the first run never suspends a closure older than 30 days at once, even with no owner to tell", async () => {
    const { owner, org } = await paidOrg("bil09g");
    await closeForPayment(org, 45);
    await asAdmin((q) => q("update public.memberships set role = 'admin' where organization_id = $1 and user_id = $2", [org, owner.id]));
    expect(await run(org)).toMatchObject({ opened: 1, notices: 0, suspended: 0 });
    expect(await orgStatus(org)).toBe("read_only");
    expect((await rowOf(org)).suspend_at.getTime()).toBeGreaterThan(Date.now() + 7 * DAY);
    expect(await run(org, new Date(Date.now() + 6 * DAY))).toMatchObject({ suspended: 0 });
    // with nobody to tell, it is suspended on its (moved) schedule
    expect(await run(org, new Date(Date.now() + 9 * DAY))).toMatchObject({ suspended: 1, notices: 0 });
    expect(await orgStatus(org)).toBe("suspended");
  });

  it("delta review: an owner exists but the notice reaches nobody: tried every run, then suspended 7 days after the day", async () => {
    const { org } = await paidOrg("bil09j");
    await closeForPayment(org, 31);
    // inside one transaction, a trigger drops every new notice of this business (taken away before the commit)
    const answers = await asAdmin(async (q) => {
      await q(`create function pg_temp.bil09_drop_notice() returns trigger language plpgsql as $f$
               begin if new.organization_id = '${org}'::uuid then return null; end if; return new; end $f$`);
      await q("create trigger bil09_drop_notice before insert on public.notifications for each row execute function pg_temp.bil09_drop_notice()");
      const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
      const call = async (days: number) =>
        (await one<{ r: Answer }>(q, "select app.run_billing_unpaid_suspensions($1::timestamptz, 200, $2) as r", [at(days), org])).r;
      const out = [await call(0), await call(9), await call(16)];
      await q("drop trigger bil09_drop_notice on public.notifications");
      await q("drop function pg_temp.bil09_drop_notice()");
      return out;
    });
    expect(answers[0]).toMatchObject({ opened: 1, notices: 0, suspended: 0 });
    // past the day, still within its 7 days: tried again, not suspended
    expect(answers[1]).toMatchObject({ notices: 0, suspended: 0 });
    expect(answers[2]).toMatchObject({ notices: 0, suspended: 1 });
    expect(await orgStatus(org)).toBe("suspended");
    expect((await rowOf(org)).notice_at).toBeNull();
  });

  it("a BIL-10 cancel opened meanwhile ends the row 'cancel_open'", async () => {
    const { org } = await paidOrg("bil09i");
    await closeForPayment(org, 31);
    await run(org);
    await asAdmin((q) => q("insert into app.billing_cancellations (organization_id, period_end) values ($1, now() + interval '5 days')", [org]));
    await run(org);
    expect((await rowOf(org)).ended_reason).toBe("cancel_open");
  });

  it("is in no API role's reach", async () => {
    const { owner, org } = await paidOrg("bil09h");
    for (const sql of ["select app.run_billing_unpaid_suspensions()", "select app.billing_unpaid_read_only_since($1)", "select * from app.billing_unpaid_suspensions"]) {
      const e = await pgError(asUser(owner.id, (q) => q(sql, sql.includes("$1") ? [org] : [])));
      expect(e.code).toBe("42501");
    }
  });
});
