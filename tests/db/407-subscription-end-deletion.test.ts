import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

// BIL-11 (owner, 24 November 2026, answer (489) א): a business whose subscription ended (closed: suspended or cancelled,
// not by staff's hand) is deleted 90 days after the end, after a 30-day and a 7-day notice to its owners, through ADM-03's
// deletion. Built OFF behind one platform switch.

type U = { id: string; email: string };
const staffIds: string[] = [];

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("update app.subscription_end_deletion_settings set enabled = false where id");
    await q("update app.subscription_end_deletions set closed_at = now(), closed_reason = 'switch_off' where closed_at is null");
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

const DAY = 86_400_000;

/** A business with an owner and an admin, suspended `daysAgo` days ago by hand: no marker of the trial-end run. */
async function unmarkedOrg(label: string, daysAgo: number) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  await asAdmin(async (q) => {
    await q("update public.organizations set status = 'suspended' where id = $1", [org]);
    await q("update app.org_suspensions set suspended_at = now() - make_interval(days => $2) where organization_id = $1 and ended_at is null", [org, daysAgo]);
  });
  return { org, owner, admin };
}

/** The same, closed `daysAgo` days ago by BIL-08's trial-end run: its log entry and transition carry the same time. */
async function suspendedOrg(label: string, daysAgo: number) {
  const made = await unmarkedOrg(label, daysAgo);
  await markTrialClosed(made.org);
  return made;
}

/** The trial-end run's marks on the open suspension. */
async function markTrialClosed(org: string) {
  const made = { org };
  await asAdmin(async (q) => {
    await q(
      `insert into app.platform_log (actor_id, action, organization_id, details, created_at)
       select null, 'trial_end.closed', s.organization_id, '{}'::jsonb, s.suspended_at
         from app.org_suspensions s where s.organization_id = $1 and s.ended_at is null`,
      [made.org],
    );
    await q(
      `insert into app.trial_end_transitions (organization_id, grace_starts_at, read_only_at, closes_at, read_only_done_at,
                                              closed_done_at, ended_at, ended_reason)
       select s.organization_id, s.suspended_at - interval '21 days', s.suspended_at - interval '7 days', s.suspended_at,
              s.suspended_at - interval '7 days', s.suspended_at, s.suspended_at, 'closed'
         from app.org_suspensions s where s.organization_id = $1 and s.ended_at is null`,
      [made.org],
    );
  });
}

/** BIL-09's run cancels a suspended business: its own marks, in one transaction. */
const autoCancel = (org: string) =>
  asAdmin(async (q) => {
    await q("update app.org_suspensions set cancelled_at = now() where organization_id = $1 and ended_at is null", [org]);
    await q("update public.organizations set status = 'cancelled' where id = $1", [org]);
    await q("insert into app.platform_log (actor_id, action, organization_id, details) values (null, 'suspension.cancelled', $1, '{}')", [org]);
  });

const run = (org: string, at: Date) =>
  asAdmin(async (q) => (await q<{ r: Record<string, unknown> }>("select app.run_subscription_end_deletions($1::timestamptz, 50, $2) as r", [at.toISOString(), org])).rows[0].r);

type Row = { ended_at: Date; delete_at: Date; notice_30_at: Date | null; notice_7_at: Date | null; closed_reason: string | null; failures: number };
const rowOf = (org: string) =>
  asAdmin(async (q) => (await q<Row>("select * from app.subscription_end_deletions where organization_id = $1 order by id desc limit 1", [org])).rows[0]);

const exists = (org: string) => asAdmin(async (q) => (await q("select 1 from public.organizations where id = $1", [org])).rowCount === 1);

/** The deletion notices a user got, oldest first. */
const notices = (org: string, userId: string) =>
  asAdmin(async (q) =>
    (
      await q<{ title: string }>(
        "select title from public.notifications where organization_id = $1 and user_id = $2 and type = 'system' and (title like 'העסק יימחק ב-%' or title like 'תזכורת: העסק יימחק ב-%' or title = 'העסק לא יימחק') order by created_at, id",
        [org, userId],
      )
    ).rows.map((r) => r.title),
  );

const setSwitch = (userId: string, on: boolean) =>
  asMfaUser(userId, async (q) => (await q<{ r: Record<string, unknown> }>("select public.platform_set_subscription_end_deletion($1) as r", [on])).rows[0].r);

/** Runs at 30 days before, 7 days before and on the day, as the daily job would. */
async function throughNotices(org: string) {
  let row = await rowOf(org);
  await run(org, new Date(row.delete_at.getTime() - 30 * DAY));
  row = await rowOf(org);
  expect(row.notice_30_at).not.toBeNull();
  await run(org, new Date(row.delete_at.getTime() - 7 * DAY));
  row = await rowOf(org);
  expect(row.notice_7_at).not.toBeNull();
  return row;
}

describe("BIL-11: deleting a business 90 days after its subscription ended (OFF by default)", () => {
  let pOwner: U, pFinance: U, pSupport: U, pReadonly: U;

  beforeAll(async () => {
    pOwner = await createUser("bil11-platform-owner");
    pFinance = await createUser("bil11-platform-finance");
    pSupport = await createUser("bil11-platform-support");
    pReadonly = await createUser("bil11-platform-readonly");
    staffIds.push(pOwner.id, pFinance.id, pSupport.id, pReadonly.id);
    await asAdmin(async (q) => {
      for (const [id, role] of [
        [pOwner.id, "owner"],
        [pFinance.id, "finance"],
        [pSupport.id, "support"],
        [pReadonly.id, "readonly"],
      ]) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [id, role]);
      }
      await q("update app.subscription_end_deletion_settings set enabled = false where id");
    });
  });

  it("is off by default; off, a run notices nothing and deletes nothing", async () => {
    const { org, owner } = await suspendedOrg("off", 200);
    const on = await asAdmin(async (q) => (await q<{ e: boolean }>("select enabled e from app.subscription_end_deletion_settings")).rows[0].e);
    expect(on).toBe(false);
    for (const days of [0, 60, 400]) {
      expect(await run(org, new Date(Date.now() + days * DAY))).toEqual({ enabled: false });
    }
    expect(await rowOf(org)).toBeUndefined();
    expect(await notices(org, owner.id)).toEqual([]);
    expect(await exists(org)).toBe(true);
  });

  it("only the platform owner switches it, and the switch is logged", async () => {
    for (const who of [pFinance, pSupport, pReadonly]) {
      expect((await pgError(setSwitch(who.id, true))).code, who.email).toBe("42501");
    }
    const member = await createUser("bil11-plain");
    expect((await pgError(setSwitch(member.id, true))).code).toBe("42501");
    // the platform owner without the second step
    expect((await pgError(asUser(pOwner.id, (q) => q("select public.platform_set_subscription_end_deletion(true)")))).code).toBe("42501");
    expect((await setSwitch(pOwner.id, true)).changed).toBe(true);
    const logged = await asAdmin(async (q) => (await q("select 1 from app.platform_log where actor_id = $1 and action = 'subscription_end_deletion.switch'", [pOwner.id])).rowCount);
    expect(logged).toBe(1);
  });

  it("notices at 30 and 7 days before, once each; deletes on the day through ADM-03's deletion", async () => {
    const { org, owner, admin } = await suspendedOrg("main", 100);
    const t0 = new Date();
    await run(org, t0);
    let row = await rowOf(org);
    // 90 days after the end have passed: at least 30 days from the first sight
    expect(row.delete_at.getTime()).toBeGreaterThanOrEqual(t0.getTime() + 30 * DAY);
    expect(row.notice_30_at).toBeNull();

    // a day before the 30-day mark: nothing yet
    await run(org, new Date(row.delete_at.getTime() - 31 * DAY));
    expect(await notices(org, owner.id)).toEqual([]);

    await run(org, new Date(row.delete_at.getTime() - 30 * DAY));
    await run(org, new Date(row.delete_at.getTime() - 29 * DAY));
    row = await rowOf(org);
    const first = await notices(org, owner.id);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatch(/^העסק יימחק ב-\d\d\/\d\d\/\d{4}$/);
    // owners only: the admin is not told
    expect(await notices(org, admin.id)).toEqual([]);

    // the 7-day notice, once; the day is not before it
    await run(org, new Date(row.delete_at.getTime() - 8 * DAY));
    expect(await notices(org, owner.id)).toHaveLength(1);
    await run(org, new Date(row.delete_at.getTime() - 7 * DAY));
    await run(org, new Date(row.delete_at.getTime() - 6 * DAY));
    row = await rowOf(org);
    const both = await notices(org, owner.id);
    expect(both).toHaveLength(2);
    expect(both[1]).toMatch(/^תזכורת: העסק יימחק ב-/);

    // a minute before the day: still there
    await run(org, new Date(row.delete_at.getTime() - 60_000));
    expect(await exists(org)).toBe(true);

    const r = await run(org, row.delete_at);
    expect(r.deleted).toBe(1);
    expect(await exists(org)).toBe(false);
    const req = await asAdmin(async (q) =>
      (await q<{ source: string; requested_by: string | null; done: boolean }>(
        "select source, requested_by, done_at is not null as done from app.org_deletions where organization_id = $1", [org])).rows);
    expect(req).toEqual([{ source: "subscription_end", requested_by: null, done: true }]);
    const log = await asAdmin(async (q) =>
      (await q<{ s: string }>("select details ->> 'source' s from app.platform_log where organization_id = $1 and action = 'org_deletion.done'", [org])).rows);
    expect(log).toEqual([{ s: "subscription_end" }]);
    // people keep their accounts
    const users = await asAdmin(async (q) => (await q("select 1 from auth.users where id = any($1)", [[owner.id, admin.id]])).rowCount);
    expect(users).toBe(2);
  });

  it("the end is the start of the closed spell; a business BIL-09 cancelled counts from its suspension", async () => {
    const { org } = await suspendedOrg("cancelled", 50);
    const since = await asAdmin(async (q) => (await q<{ s: Date }>("select suspended_at s from app.org_suspensions where organization_id = $1", [org])).rows[0].s);
    await autoCancel(org);
    await run(org, new Date());
    const row = await rowOf(org);
    expect(row.ended_at.getTime()).toBe(since.getTime());
    // 90 days after the end (more than 30 from now), at the start of the next local day
    expect(row.delete_at.getTime()).toBeGreaterThanOrEqual(since.getTime() + 90 * DAY);
    expect(row.delete_at.getTime()).toBeLessThanOrEqual(since.getTime() + 92 * DAY);
  });

  it("not ended: read-only by billing, an open business, a business cancelled with no known end", async () => {
    const owner = await createUser("bil11-open-owner");
    const open = await createOrg(owner.id, "עסק פתוח");
    const readOnly = await createOrg(owner.id, "עסק בקריאה בלבד");
    const direct = await createOrg(owner.id, "עסק שבוטל ישירות");
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'read_only' where id = $1", [readOnly]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [direct]);
    });
    for (const org of [open, readOnly, direct]) {
      await run(org, new Date(Date.now() + 400 * DAY));
      expect(await rowOf(org)).toBeUndefined();
      expect(await exists(org)).toBe(true);
    }
  });

  it("a business that opened again before the day is never deleted; closing again starts anew", async () => {
    const { org, owner } = await suspendedOrg("reopened", 100);
    await run(org, new Date());
    const row = await throughNotices(org);
    // paid: the business opens
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await run(org, row.delete_at);
    await run(org, new Date(row.delete_at.getTime() + DAY));
    expect(await exists(org)).toBe(true);
    expect((await rowOf(org)).closed_reason).toBe("reopened");
    expect(await notices(org, owner.id)).toHaveLength(2);
    // closed again: a new spell, new notices from the start
    // by hand: no marker, not covered; closed by the trial-end run: covered
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
    await run(org, new Date());
    expect((await rowOf(org)).closed_reason).toBe("reopened");
    await markTrialClosed(org);
    await run(org, new Date());
    const fresh = await rowOf(org);
    expect(fresh.closed_reason).toBeNull();
    expect(fresh.notice_30_at).toBeNull();
    expect(fresh.ended_at.getTime()).toBeGreaterThan(row.ended_at.getTime());
  });

  it("a hand assignment by staff after the end stops it, also on the day itself", async () => {
    const { org } = await suspendedOrg("assigned", 100);
    await run(org, new Date());
    const row = await throughNotices(org);
    await asAdmin((q) =>
      q("insert into app.platform_assignments (organization_id, assigned_at, kind) values ($1, now(), 'subscription') on conflict (organization_id) do update set assigned_at = excluded.assigned_at", [org]));
    await run(org, row.delete_at);
    expect(await exists(org)).toBe(true);
    expect((await rowOf(org)).closed_reason).toBe("staff");
    // and it does not come back for the same spell
    await run(org, new Date(row.delete_at.getTime() + DAY));
    expect((await rowOf(org)).closed_reason).toBe("staff");
  });

  it("a status staff set by hand (logged) is never covered", async () => {
    const owner = await createUser("bil11-hand-owner");
    const org = await createOrg(owner.id, "עסק שהושעה ידנית");
    await asMfaUser(pOwner.id, (q) => q("select public.platform_set_org_status($1, 'suspended', 'בדיקה')", [org]));
    await asAdmin((q) => q("update app.org_suspensions set suspended_at = now() - interval '200 days' where organization_id = $1 and ended_at is null", [org]));
    await run(org, new Date(Date.now() + 400 * DAY));
    expect(await rowOf(org)).toBeUndefined();
  });

  it("staff stop one business's deletion; its owners are told; it stays stopped for that spell", async () => {
    const { org, owner } = await suspendedOrg("stopped", 100);
    await run(org, new Date());
    const row = await throughNotices(org);
    const plain = await createUser("bil11-stop-plain");
    expect((await pgError(asMfaUser(plain.id, (q) => q("select public.platform_stop_subscription_end_deletion($1)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(pReadonly.id, (q) => q("select public.platform_stop_subscription_end_deletion($1)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.platform_stop_subscription_end_deletion($1)", [org])))).code).toBe("42501");
    const answer = await asMfaUser(pFinance.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.platform_stop_subscription_end_deletion($1) r", [org])).rows[0].r);
    expect(answer.ok).toBe(true);
    await run(org, row.delete_at);
    await run(org, new Date(row.delete_at.getTime() + 10 * DAY));
    expect(await exists(org)).toBe(true);
    expect((await rowOf(org)).closed_reason).toBe("stopped");
    expect((await notices(org, owner.id)).at(-1)).toBe("העסק לא יימחק");
    const logged = await asAdmin(async (q) => (await q("select 1 from app.platform_log where organization_id = $1 and action = 'subscription_end_deletion.stop'", [org])).rowCount);
    expect(logged).toBe(1);
  });

  it("a stop before the run saw the business holds too", async () => {
    const { org } = await suspendedOrg("early-stop", 100);
    await asMfaUser(pSupport.id, (q) => q("select public.platform_stop_subscription_end_deletion($1)", [org]));
    await run(org, new Date());
    expect((await rowOf(org)).closed_reason).toBe("stopped");
    await run(org, new Date(Date.now() + 400 * DAY));
    expect(await exists(org)).toBe(true);
  });

  it("the card: the platform owner and finance read it (logged); counts and dates only", async () => {
    const { org } = await suspendedOrg("card", 100);
    await run(org, new Date());
    for (const who of [pSupport, pReadonly]) {
      expect((await pgError(asMfaUser(who.id, (q) => q("select public.platform_subscription_end_deletion_status()")))).code).toBe("42501");
    }
    const status = await asMfaUser(pFinance.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.platform_subscription_end_deletion_status() r")).rows[0].r);
    expect(status.enabled).toBe(true);
    expect(status.purge_ready).toBe(true);
    expect(Number(status.waiting)).toBeGreaterThanOrEqual(1);
    expect(Number(status.deleted)).toBeGreaterThanOrEqual(1);
    const item = (status.items as Record<string, unknown>[]).find((i) => i.organization_id === org);
    expect(Object.keys(item ?? {}).sort()).toEqual(["business", "delete_at", "ended_at", "failures", "gave_up_at", "notice_30_at", "notice_7_at", "organization_id", "status"]);
    const logged = await asAdmin(async (q) => (await q("select 1 from app.platform_log where actor_id = $1 and action = 'subscription_end_deletion.read'", [pFinance.id])).rowCount);
    expect(logged).toBeGreaterThanOrEqual(1);
  });

  it("switching off closes every waiting row; switching on again warns from the start", async () => {
    const { org, owner } = await suspendedOrg("switch", 100);
    await run(org, new Date());
    await throughNotices(org);
    expect((await setSwitch(pOwner.id, false)).changed).toBe(true);
    expect((await rowOf(org)).closed_reason).toBe("switch_off");
    expect(await run(org, new Date(Date.now() + 400 * DAY))).toEqual({ enabled: false });
    expect(await exists(org)).toBe(true);
    await setSwitch(pOwner.id, true);
    await run(org, new Date());
    const fresh = await rowOf(org);
    expect(fresh.closed_reason).toBeNull();
    expect(fresh.notice_30_at).toBeNull();
    expect(await notices(org, owner.id)).toHaveLength(2);
  });

  it("no marker, no deletion: a suspension set by hand (or backfilled) and a cancellation by hand are never covered", async () => {
    const { org: hand } = await unmarkedOrg("unmarked", 200);
    const { org: handCancel } = await suspendedOrg("hand-cancel", 200);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [handCancel]));
    for (const org of [hand, handCancel]) {
      await run(org, new Date());
      await run(org, new Date(Date.now() + 400 * DAY));
      expect(await rowOf(org), org).toBeUndefined();
      expect(await exists(org)).toBe(true);
    }
  });

  it("a staff status change on a cancelled spell stops it", async () => {
    const { org } = await suspendedOrg("cancel-staff", 100);
    await autoCancel(org);
    await run(org, new Date());
    expect((await rowOf(org)).closed_reason).toBeNull();
    await asMfaUser(pOwner.id, (q) => q("select public.platform_set_org_status($1, 'cancelled', 'בדיקה')", [org]));
    await run(org, new Date(Date.now() + 400 * DAY));
    expect((await rowOf(org)).closed_reason).toBe("staff");
    expect(await exists(org)).toBe(true);
  });

  it("an ADM-03 deletion pending leaves it to ADM-03; once the owner cancels it the spell is covered again", async () => {
    const { org, owner } = await suspendedOrg("adm03", 100);
    await run(org, new Date());
    await asAdmin((q) =>
      q("insert into app.org_deletions (organization_id, requested_by, confirmed_at, scheduled_for) values ($1, $2, now(), now() + interval '30 days')", [org, owner.id]));
    await run(org, new Date());
    expect((await rowOf(org)).closed_reason).toBe("owner_deletion");
    await asAdmin((q) => q("update app.org_deletions set cancelled_at = now() where organization_id = $1 and cancelled_at is null", [org]));
    await run(org, new Date());
    const fresh = await rowOf(org);
    expect(fresh.closed_reason).toBeNull();
    expect(fresh.notice_30_at).toBeNull();
  });

  it("no deletion without the 7-day notice, even when the day has passed", async () => {
    const { org, owner } = await suspendedOrg("no-notice", 100);
    await run(org, new Date());
    const past = (o: string) =>
      asAdmin((q) => q("update app.subscription_end_deletions set delete_at = now() - interval '1 day' where organization_id = $1 and closed_at is null", [o]));
    await past(org);
    const now = new Date();
    await run(org, now);
    let row = await rowOf(org);
    expect(await exists(org)).toBe(true);
    expect(row.notice_30_at).not.toBeNull();
    expect(row.delete_at.getTime()).toBeGreaterThanOrEqual(now.getTime() + 30 * DAY);
    await past(org);
    await run(org, now);
    row = await rowOf(org);
    expect(await exists(org)).toBe(true);
    expect(row.notice_7_at).not.toBeNull();
    // at least 7 full local days after the notice's day
    expect(row.delete_at.getTime()).toBeGreaterThanOrEqual(now.getTime() + 7 * DAY);
    expect(await notices(org, owner.id)).toHaveLength(2);
  });

  it("a notice that reaches no active owner is not counted, and the business waits", async () => {
    const { org, owner } = await suspendedOrg("nobody", 100);
    await run(org, new Date());
    const row = await rowOf(org);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, owner.id]));
    const r = await run(org, new Date(row.delete_at.getTime() - 30 * DAY));
    expect(r.unreached).toBe(1);
    expect((await rowOf(org)).notice_30_at).toBeNull();
    await run(org, new Date(row.delete_at.getTime() + 400 * DAY));
    expect(await exists(org)).toBe(true);
  });

  it("the cancelled wording asks to contact support; the suspended one to renew", async () => {
    const { org: s1, owner: o1 } = await suspendedOrg("word-s", 100);
    const { org: c1, owner: o2 } = await suspendedOrg("word-c", 100);
    await autoCancel(c1);
    for (const org of [s1, c1]) {
      await run(org, new Date());
      const row = await rowOf(org);
      await run(org, new Date(row.delete_at.getTime() - 30 * DAY));
    }
    const body = (org: string, user: string) =>
      asAdmin(async (q) => (await q<{ b: string }>("select body b from public.notifications where organization_id = $1 and user_id = $2 and title like 'העסק יימחק ב-%'", [org, user])).rows[0].b);
    expect(await body(s1, o1.id)).toContain("חדשו את המנוי");
    expect(await body(c1, o2.id)).toContain("פנו לתמיכה");
    expect(await body(c1, o2.id)).not.toContain("חדשו");
  });

  it("the purge missing: nothing is deleted, the row waits", async () => {
    const { org } = await suspendedOrg("no-purge", 100);
    await run(org, new Date());
    const row = await throughNotices(org);
    const r = await asAdmin(async (q) => {
      await q("alter function app.org_deletion_purge(uuid) rename to org_deletion_purge_hidden");
      const res = (await q<{ r: Record<string, unknown> }>("select app.run_subscription_end_deletions($1::timestamptz, 50, $2) as r", [row.delete_at.toISOString(), org])).rows[0].r;
      await q("alter function app.org_deletion_purge_hidden(uuid) rename to org_deletion_purge");
      return res;
    });
    expect(r.waiting_purge).toBe(1);
    expect(r.deleted).toBe(0);
    expect(await exists(org)).toBe(true);
    expect(await asAdmin(async (q) => (await q("select 1 from app.org_deletions where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await rowOf(org)).closed_reason).toBeNull();
  });

  it("a failing purge is counted and rolled back; after 3 in a row the row is given up, logged once", async () => {
    const { org } = await suspendedOrg("purge-fails", 100);
    await run(org, new Date());
    const row = await throughNotices(org);
    const failingRun = () =>
      asAdmin(async (q) => {
        await q("create function public.bil11_test_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$");
        await q(`create trigger bil11_test_boom before delete on public.organizations for each row when (old.id = '${org}') execute function public.bil11_test_boom()`);
        const res = (await q<{ r: Record<string, unknown> }>("select app.run_subscription_end_deletions($1::timestamptz, 50, $2) as r", [row.delete_at.toISOString(), org])).rows[0].r;
        await q("drop trigger bil11_test_boom on public.organizations");
        await q("drop function public.bil11_test_boom()");
        return res;
      });
    const first = await failingRun();
    expect(first.failed).toBe(1);
    expect(await exists(org)).toBe(true);
    expect(await asAdmin(async (q) => (await q("select 1 from app.org_deletions where organization_id = $1", [org])).rowCount)).toBe(0);
    expect((await rowOf(org)).failures).toBe(1);
    await failingRun();
    const third = await failingRun();
    expect(third.gave_up).toBe(1);
    const gave = await asAdmin(async (q) => (await q<{ g: Date | null }>("select gave_up_at g from app.subscription_end_deletions where organization_id = $1 and closed_at is null", [org])).rows[0].g);
    expect(gave).not.toBeNull();
    // given up: not tried again, not deleted
    const after = await run(org, new Date(row.delete_at.getTime() + DAY));
    expect(after.failed).toBe(0);
    expect(after.deleted).toBe(0);
    expect(await exists(org)).toBe(true);
    const logs = await asAdmin(async (q) =>
      (await q<{ a: string; n: number }>("select action a, count(*)::int n from app.platform_log where organization_id = $1 and action like 'subscription_end_deletion.%' group by 1 order by 1", [org])).rows);
    expect(logs).toEqual([{ a: "subscription_end_deletion.failed", n: 3 }, { a: "subscription_end_deletion.gave_up", n: 1 }]);
  });

  it("the REAL trial-end run and the REAL cancel-after-suspension run leave the marks the rule reads", async () => {
    // both switches are global: remember them and put them back
    const before = await asAdmin(async (q) =>
      (
        await q<{ te: boolean; tea: Date | null; sc: boolean; sca: Date | null }>(
          `select t.enabled te, t.enabled_at tea, c.enabled sc, c.enabled_at sca
             from app.trial_end_settings t, app.suspension_cancel_settings c where t.id and c.id`,
        )
      ).rows[0],
    );
    const owner = await createUser("bil11-real-owner");
    const org = await createOrg(owner.id, "עסק שהניסיון שלו נגמר");
    const since = () => asAdmin(async (q) => (await q<{ s: Date | null }>("select app.subscription_end_since($1) s", [org])).rows[0].s);
    try {
      await asAdmin(async (q) => {
        await q("update public.subscriptions set trial_ends_at = now() - interval '30 days' where organization_id = $1", [org]);
        await q("update app.trial_end_settings set enabled = true, enabled_at = now() - interval '60 days' where id");
      });
      // every run with its default p_now (= now(), as the cron calls it); between runs only the transition's planned
      // moments are moved into the past, as the days would pass
      const trialRun = () => asAdmin((q) => q("select app.run_trial_end(p_org => $1)", [org]));
      await trialRun(); // the transition starts and the day-before notice goes out
      await asAdmin((q) =>
        q("update app.trial_end_transitions set notice_1_at = now() - interval '1 hour', read_only_at = now() - interval '1 minute' where organization_id = $1 and ended_at is null", [org]));
      await trialRun(); // read-only
      const ro = await asAdmin(async (q) => (await q<{ s: string }>("select status::text s from public.organizations where id = $1", [org])).rows[0].s);
      expect(ro).toBe("read_only");
      await asAdmin((q) =>
        q("update app.trial_end_transitions set notice_close_1_at = now() - interval '1 hour', closes_at = now() - interval '1 minute' where organization_id = $1 and ended_at is null", [org]));
      await trialRun(); // closed: suspended
      const susp = await asAdmin(async (q) =>
        (await q<{ s: string; at: Date }>(
          "select o.status::text s, x.suspended_at at from public.organizations o join app.org_suspensions x on x.organization_id = o.id and x.ended_at is null where o.id = $1", [org])).rows[0]);
      expect(susp.s).toBe("suspended");
      expect((await since())?.getTime()).toBe(susp.at.getTime());

      // BIL-09's run, also with its default p_now: plans the day, then (its days passed) cancels
      await asAdmin((q) => q("update app.suspension_cancel_settings set enabled = true, enabled_at = coalesce(enabled_at, now()) where id"));
      const cancelRun = () => asAdmin((q) => q("select app.run_suspension_cancel(p_org => $1)", [org]));
      await cancelRun();
      await asAdmin((q) =>
        q("update app.org_suspensions set notice_14_at = now() - interval '2 hours', notice_3_at = now() - interval '1 hour', cancel_at = now() - interval '1 minute' where organization_id = $1 and ended_at is null", [org]));
      await cancelRun();
      const st = await asAdmin(async (q) => (await q<{ s: string }>("select status::text s from public.organizations where id = $1", [org])).rows[0].s);
      expect(st).toBe("cancelled");
      expect((await since())?.getTime()).toBe(susp.at.getTime());
      await run(org, new Date());
      expect((await rowOf(org)).closed_reason).toBeNull();
    } finally {
      await asAdmin(async (q) => {
        await q("update app.trial_end_settings set enabled = $1, enabled_at = $2 where id", [before.te, before.tea]);
        await q("update app.suspension_cancel_settings set enabled = $1, enabled_at = $2 where id", [before.sc, before.sca]);
      });
    }
  });

  it("nothing is reachable by anon, authenticated or the service role besides the three platform functions", async () => {
    const owner = await createUser("bil11-reach");
    for (const sql of [
      "select * from app.subscription_end_deletions",
      "select * from app.subscription_end_deletion_settings",
      "select app.run_subscription_end_deletions()",
      "select app.subscription_end_since(gen_random_uuid())",
    ]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql)))).code, sql).toBe("42501");
      expect((await pgError(asService((q) => q(sql)))).code, sql).toBe("42501");
      expect((await pgError(asAnon((q) => q(sql)))).code, sql).toBe("42501");
    }
    for (const sql of [
      "select public.platform_subscription_end_deletion_status()",
      "select public.platform_set_subscription_end_deletion(true)",
      "select public.platform_stop_subscription_end_deletion(gen_random_uuid())",
    ]) {
      expect((await pgError(asAnon((q) => q(sql)))).code, sql).toBe("42501");
    }
    const grants = await asAdmin(async (q) =>
      (
        await q<{ f: string; anon: boolean; authn: boolean; service: boolean }>(
          `select p.oid::regprocedure::text f,
                  has_function_privilege('anon', p.oid, 'execute') anon,
                  has_function_privilege('authenticated', p.oid, 'execute') authn,
                  has_function_privilege('service_role', p.oid, 'execute') service
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('app', 'public') and p.proname like '%subscription_end%' order by 1`,
        )
      ).rows,
    );
    for (const g of grants) {
      expect(g.anon, g.f).toBe(false);
      expect(g.authn, g.f).toBe(g.f.startsWith("platform_"));
    }
    expect(grants.filter((g) => g.authn).map((g) => g.f).sort()).toEqual([
      "platform_set_subscription_end_deletion(boolean)",
      "platform_stop_subscription_end_deletion(uuid)",
      "platform_subscription_end_deletion_status()",
    ]);
  });
});
