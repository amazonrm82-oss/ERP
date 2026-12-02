import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Reply = Record<string, unknown>;

const TITLE = "דף קביעת תור של צוות נשאר בלי נציגים";
const hours = (start: string, end: string) => Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start, end }]]));

/**
 * CAL-15 follow-up (owner, 2 December 2026, "הצעה 4"): a team booking page left with no rep tells its managers (the
 * team's and the teams' above, role manager) and the owners once per emptiness, and its public page answers
 * {no_reps: true} and nothing else. A personal page is unchanged.
 */
describe("team booking page with no reps (CAL-15)", () => {
  let owner: U, admin: U, manager: U, parentMgr: U, otherMgr: U, repA: U, mgrRep: U, extra: U, loner: U;
  let org: string, team: string, parentTeam: string, otherTeam: string, type: string;
  let pageId: string, token: string, personalToken: string;

  const publicPage = (t: string) =>
    asService(async (q) => (await q<{ r: Reply }>("select public.booking_page_public($1, null, null) as r", [t])).rows[0].r);
  const publicCode = async (t: string) => {
    try {
      await publicPage(t);
      return "found";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  };
  /** how many "no reps" notices each person has */
  const told = async () =>
    asAdmin(async (q) => {
      const rows = (await q<{ user_id: string; n: number }>("select user_id, count(*)::int as n from public.notifications where organization_id = $1 and title = $2 group by user_id", [org, TITLE])).rows;
      const by = Object.fromEntries(rows.map((r) => [r.user_id, r.n]));
      return (u: U) => by[u.id] ?? 0;
    });
  const notices = async () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.notifications where organization_id = $1 and title = $2", [org, TITLE])).rows[0].n);
  const roleOf = (u: U, role: string) =>
    asAdmin((q) => q("update public.memberships set role = $3::text::public.membership_role, seat_type = case when $3::text = 'viewer' then 'view' else 'full' end::public.seat_type where organization_id = $1 and user_id = $2", [org, u.id, role]));

  beforeAll(async () => {
    owner = await createUser("np-owner");
    org = await createOrg(owner.id, "עסק בלי נציגים");
    admin = await addMember(org, owner.id, "admin", "np-admin");
    manager = await addMember(org, owner.id, "manager", "np-manager");
    parentMgr = await addMember(org, owner.id, "manager", "np-parent");
    otherMgr = await addMember(org, owner.id, "manager", "np-other");
    repA = await addMember(org, owner.id, "member", "np-a");
    mgrRep = await addMember(org, owner.id, "manager", "np-mgr-rep");
    extra = await addMember(org, owner.id, "member", "np-extra");
    loner = await addMember(org, owner.id, "member", "np-loner");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"booking_page\": true, \"booking_team_pages\": true}' where organization_id = $1", [org]);
      await q("update public.profiles set working_hours = $2 where id = any($1::uuid[])", [[repA.id, mgrRep.id, extra.id, loner.id], JSON.stringify(hours("09:00", "17:00"))]);
      parentTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'אזור') returning id", [org])).rows[0].id;
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, 'מכירות', $2) returning id", [org, parentTeam])).rows[0].id;
      otherTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'שירות') returning id", [org])).rows[0].id;
      // the team's manager (no hours: never a rep with hours), a manager above, a manager of another team (not told)
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, parentTeam, parentMgr.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, otherTeam, otherMgr.id]);
      for (const u of [repA, mgrRep]) await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, u.id]);
    });
    type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיחה', 30) returning id", [org])).rows[0].id,
    );
    const page = await asUser(manager.id, async (q) =>
      (await q<{ id: string; token: string }>("insert into public.booking_pages (organization_id, title, meeting_type_id, team_id) values ($1, 'תור לצוות', $2, $3) returning id, token", [org, type, team])).rows[0],
    );
    pageId = page.id;
    token = page.token;
    personalToken = await asUser(loner.id, async (q) =>
      (await q<{ token: string }>("insert into public.booking_pages (organization_id, title, meeting_type_id, user_id) values ($1, 'תור אישי', $2, $3) returning token", [org, type, loner.id])).rows[0].token,
    );
  });

  it("a page with reps tells no one and shows its page", async () => {
    expect(await notices()).toBe(0);
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("emptied by a role change and an opt-out: one notice to the page's managers and the owners", async () => {
    // repA becomes a viewer: mgrRep still has hours, nothing told
    await roleOf(repA, "viewer");
    expect(await notices()).toBe(0);
    // the last rep, a manager, opts out: the page is empty
    await asUser(mgrRep.id, (q) => q("insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [org, mgrRep.id]));
    const n = await told();
    expect([n(manager), n(parentMgr), n(owner)]).toEqual([1, 1, 1]);
    // an admin, a manager of another team, the rep who left: not told
    expect([n(admin), n(otherMgr), n(mgrRep), n(repA)]).toEqual([0, 0, 0, 0]);
    // the notice holds the page's title only
    const body = await asAdmin(async (q) => (await q<{ body: string; type: string }>("select body, type from public.notifications where organization_id = $1 and title = $2 limit 1", [org, TITLE])).rows[0]);
    expect(body.type).toBe("system");
    expect(body.body).toContain('"תור לצוות"');
  });

  it("the public page answers no_reps and nothing else", async () => {
    expect(await publicPage(token)).toEqual({ no_reps: true });
  });

  it("does not tell again while the page stays empty", async () => {
    // another change that rechecks the business's pages: still empty
    await roleOf(extra, "manager");
    await roleOf(extra, "member");
    await asAdmin((q) => q("select app.sweep_empty_team_pages(2000)"));
    expect(await notices()).toBe(3);
  });

  it("refilled, then emptied by removing the member from the team: a new notice", async () => {
    await asUser(mgrRep.id, (q) => q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2", [org, mgrRep.id]));
    expect(await asAdmin(async (q) => (await q<{ e: string | null }>("select empty_since as e from app.booking_team_page_empty_marks where page_id = $1", [pageId])).rows[0].e)).toBeNull();
    expect((await publicPage(token)).title).toBe("תור לצוות");
    expect(await notices()).toBe(3);
    await asUser(owner.id, (q) => q("delete from public.team_members where team_id = $1 and user_id = $2", [team, mgrRep.id]));
    const n = await told();
    expect([n(manager), n(parentMgr), n(owner)]).toEqual([2, 2, 2]);
    expect(await publicPage(token)).toEqual({ no_reps: true });
  });

  it("refilled, then emptied by a role change: a new notice", async () => {
    await roleOf(repA, "member");
    expect(await notices()).toBe(6);
    await roleOf(repA, "viewer");
    const n = await told();
    expect([n(manager), n(parentMgr), n(owner)]).toEqual([3, 3, 3]);
  });

  it("a move inside one transaction (out and back in) tells no one", async () => {
    await roleOf(repA, "member");
    await asUser(owner.id, async (q) => {
      await q("delete from public.team_members where team_id = $1 and user_id = $2", [team, repA.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, repA.id]);
    });
    expect(await notices()).toBe(9);
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("losing working hours empties the page", async () => {
    await asAdmin((q) => q("update public.profiles set working_hours = null where id = $1", [repA.id]));
    expect(await notices()).toBe(12);
    expect(await publicPage(token)).toEqual({ no_reps: true });
    await asAdmin((q) => q("update public.profiles set working_hours = $2 where id = $1", [repA.id, JSON.stringify(hours("09:00", "17:00"))]));
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("the sweep catches a change no trigger saw, once", async () => {
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, repA.id]);
    });
    expect(await notices()).toBe(12);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.sweep_empty_team_pages(2000) as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(await notices()).toBe(15);
    await asAdmin((q) => q("select app.sweep_empty_team_pages(2000)"));
    expect(await notices()).toBe(15);
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, repA.id]));
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("a switched-off team page is not found, not no_reps; a personal page without hours is not found and tells no one", async () => {
    await asUser(manager.id, (q) => q("update public.booking_pages set is_active = false where id = $1", [pageId]));
    expect(await publicCode(token)).toBe("P0002");
    await asUser(manager.id, (q) => q("update public.booking_pages set is_active = true where id = $1", [pageId]));
    expect((await publicPage(token)).title).toBe("תור לצוות");

    expect((await publicPage(personalToken)).title).toBe("תור אישי");
    await asAdmin((q) => q("update public.profiles set working_hours = null where id = $1", [loner.id]));
    expect(await publicCode(personalToken)).toBe("P0002");
    expect(await notices()).toBe(15);
  });

  it("no role may call the helpers", async () => {
    const callable = await asAdmin(async (q) =>
      (
        await q<{ f: string }>(
          `select r || ':' || f as f from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['app.booking_team_page_check(uuid)', 'app.booking_team_pages_recheck(uuid)', 'app.sweep_empty_team_pages(integer)',
                          'app.booking_team_page_managers(uuid, uuid)']) f
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows.map((x) => x.f),
    );
    expect(callable).toEqual([]);
  });
});
