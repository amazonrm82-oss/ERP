import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Reply = Record<string, unknown>;

const TITLE = "דף קביעת תור של צוות נשאר בלי נציגים";
const hours = (start: string, end: string) => Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start, end }]]));

/**
 * CAL-15 follow-up (owner, 2 December 2026, "הצעה 4"; answers (630) א, (631) ב, (632) ב): a team booking page left with no
 * rep tells its managers (the team's and the teams' above, role manager) and the owners once per emptiness, at most once a
 * day per page, only while the business can write, shows its public pages and holds both plan keys; the marks are kept
 * either way. Its public page answers {no_reps: true} with the title, the business's display name, brand and phone, and its
 * link preview shows the business. A personal page is unchanged.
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
  let sender = 0;
  const preview = (t: string) =>
    asService(async (q) => (await q<{ p: Reply }>("select public.link_preview_public('booking', $1, $2) as p", [t, `np-${process.pid}-${sender++}`])).rows[0].p);
  const mark = () =>
    asAdmin(async (q) => (await q<{ e: string | null; t: string | null }>("select empty_since as e, told_at as t from app.booking_team_page_empty_marks where page_id = $1", [pageId])).rows[0]);
  const pending = () =>
    asAdmin(async (q) => (await q<{ p: boolean }>("select tell_pending as p from app.booking_team_page_empty_marks where page_id = $1", [pageId])).rows[0].p);
  /** the last notice is older than the day's cool-down */
  const ageNotice = () => asAdmin((q) => q("update app.booking_team_page_empty_marks set told_at = now() - interval '25 hours' where page_id = $1", [pageId]));
  const keys = (on: boolean) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('booking_team_pages', $2::boolean) where organization_id = $1", [org, on]));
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
      await q("update public.organizations set phone = '03-5551234' where id = $1", [org]);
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
    // an admin, a manager of another team, the rep who left: not told (owner (630) א)
    expect([n(admin), n(otherMgr), n(mgrRep), n(repA)]).toEqual([0, 0, 0, 0]);
    // the notice holds the page's title only
    const body = await asAdmin(async (q) => (await q<{ body: string; type: string }>("select body, type from public.notifications where organization_id = $1 and title = $2 limit 1", [org, TITLE])).rows[0]);
    expect(body.type).toBe("system");
    expect(body.body).toContain('"תור לצוות"');
    const m = await mark();
    expect(m.e).not.toBeNull();
    expect(m.t).not.toBeNull();
  });

  it("the public page answers no_reps with the title, the business's name, brand and phone, nothing else; the preview shows the business", async () => {
    const r = await publicPage(token);
    expect(Object.keys(r).sort()).toEqual(["brand", "built_with", "business", "no_reps", "phone", "title"]);
    expect(r).toMatchObject({ no_reps: true, title: "תור לצוות", business: "עסק בלי נציגים", phone: "03-5551234", brand: { logo: null, color: null } });
    // counted as a view like a found page: 60 per sender in 10 minutes, then rate limited
    const sender = `np-views-${process.pid}`;
    const view = () => asService(async (q) => (await q<{ r: Reply }>("select public.booking_page_public($1, null, $2) as r", [token, sender])).rows[0].r);
    for (let i = 0; i < 60; i++) expect((await view()).no_reps, `view ${i + 1}`).toBe(true);
    expect(await view()).toEqual({ rate_limited: true });
    await asAdmin((q) => q("delete from app.booking_view_counts where page_id = $1", [pageId]));
    expect(await preview(token)).toMatchObject({ business: "עסק בלי נציגים" });
    expect((await preview(token)).not_found).toBeUndefined();
  });

  it("does not tell again while the page stays empty", async () => {
    // another change that rechecks the business's pages: still empty
    await roleOf(extra, "manager");
    await roleOf(extra, "member");
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(3);
  });

  it("refilled and emptied again within a day: held by the cool-down, told once the day has passed", async () => {
    await asUser(mgrRep.id, (q) => q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2", [org, mgrRep.id]));
    expect((await mark()).e).toBeNull();
    expect((await publicPage(token)).title).toBe("תור לצוות");
    await asUser(mgrRep.id, (q) => q("insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [org, mgrRep.id]));
    expect((await mark()).e).not.toBeNull();
    expect(await notices()).toBe(3);
    expect(await pending()).toBe(true);
    // the day passes with the page still empty: the held notice goes out once
    await ageNotice();
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(6);
    expect(await pending()).toBe(false);
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(6);
    await asUser(mgrRep.id, (q) => q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2", [org, mgrRep.id]));
    expect((await mark()).e).toBeNull();
  });

  it("refilled, then emptied by removing the member from the team a day later: a new notice", async () => {
    await ageNotice();
    await asUser(owner.id, (q) => q("delete from public.team_members where team_id = $1 and user_id = $2", [team, mgrRep.id]));
    const n = await told();
    expect([n(manager), n(parentMgr), n(owner)]).toEqual([3, 3, 3]);
    expect((await publicPage(token)).no_reps).toBe(true);
  });

  it("refilled, then emptied by a role change: a new notice", async () => {
    await roleOf(repA, "member");
    expect(await notices()).toBe(9);
    await ageNotice();
    await roleOf(repA, "viewer");
    const n = await told();
    expect([n(manager), n(parentMgr), n(owner)]).toEqual([4, 4, 4]);
  });

  it("a move inside one transaction (out and back in) tells no one", async () => {
    await roleOf(repA, "member");
    await ageNotice();
    await asUser(owner.id, async (q) => {
      await q("delete from public.team_members where team_id = $1 and user_id = $2", [team, repA.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, repA.id]);
    });
    expect(await notices()).toBe(12);
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("losing working hours empties the page", async () => {
    await asAdmin((q) => q("update public.profiles set working_hours = null where id = $1", [repA.id]));
    expect(await notices()).toBe(15);
    expect((await publicPage(token)).no_reps).toBe(true);
    await asAdmin((q) => q("update public.profiles set working_hours = $2 where id = $1", [repA.id, JSON.stringify(hours("09:00", "17:00"))]));
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("the sweep catches a change no trigger saw, once", async () => {
    await ageNotice();
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, repA.id]);
    });
    expect(await notices()).toBe(15);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.sweep_empty_team_pages(300) as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect(await notices()).toBe(18);
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(18);
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, repA.id]));
    expect((await publicPage(token)).title).toBe("תור לצוות");
  });

  it("a business that cannot write is not told then; once it can again with the page still empty, the sweep tells once", async () => {
    await ageNotice();
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      await roleOf(repA, "viewer");
      expect((await mark()).e).not.toBeNull();
      expect(await pending()).toBe(true);
      expect(await notices()).toBe(18);
      expect(await publicPage(token)).toEqual({ unavailable: true });
      expect((await preview(token)).not_found).toBe(true);
      await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
      expect(await notices()).toBe(18);
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(21);
    expect(await pending()).toBe(false);
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(21);
    await roleOf(repA, "member");
    expect((await mark()).e).toBeNull();
  });

  it("without the team-pages key nothing is told and the mark is set silently; regaining it on a still-empty page tells no one", async () => {
    await ageNotice();
    await keys(false);
    try {
      await roleOf(repA, "viewer");
      expect((await mark()).e).not.toBeNull();
      expect(await pending()).toBe(false);
      expect(await notices()).toBe(21);
      // the page is plain not found without the key, and so is its preview
      expect(await publicCode(token)).toBe("P0002");
      expect((await preview(token)).not_found).toBe(true);
    } finally {
      await keys(true);
    }
    // the key is back while the page is still empty: the sweep and a recheck send nothing stale
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    await roleOf(extra, "manager");
    await roleOf(extra, "member");
    expect(await notices()).toBe(21);
    expect((await publicPage(token)).no_reps).toBe(true);
    await roleOf(repA, "member");
    expect((await mark()).e).toBeNull();
  });

  it("a notice held by the cool-down is dropped when the team-pages key goes; regaining it tells no one", async () => {
    const before = await notices();
    await asAdmin((q) => q("update app.booking_team_page_empty_marks set told_at = now() where page_id = $1", [pageId]));
    await roleOf(repA, "viewer");
    expect(await pending()).toBe(true);
    expect(await notices()).toBe(before);
    await keys(false);
    try {
      await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
      expect(await pending()).toBe(false);
    } finally {
      await keys(true);
    }
    await ageNotice();
    await asAdmin((q) => q("select app.sweep_empty_team_pages(300)"));
    expect(await notices()).toBe(before);
    await roleOf(repA, "member");
    expect((await mark()).e).toBeNull();
  });

  it("a switched-off team page is not found, not no_reps; a personal page without hours is not found and tells no one", async () => {
    await asUser(manager.id, (q) => q("update public.booking_pages set is_active = false where id = $1", [pageId]));
    expect(await publicCode(token)).toBe("P0002");
    expect((await preview(token)).not_found).toBe(true);
    await asUser(manager.id, (q) => q("update public.booking_pages set is_active = true where id = $1", [pageId]));
    expect((await publicPage(token)).title).toBe("תור לצוות");

    expect((await publicPage(personalToken)).title).toBe("תור אישי");
    await asAdmin((q) => q("update public.profiles set working_hours = null where id = $1", [loner.id]));
    expect(await publicCode(personalToken)).toBe("P0002");
    expect((await preview(personalToken)).not_found).toBe(true);
    expect(await notices()).toBe(21);
  });

  it("no role may call the helpers", async () => {
    const callable = await asAdmin(async (q) =>
      (
        await q<{ f: string }>(
          `select r || ':' || f as f from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['app.booking_team_page_check(uuid)', 'app.booking_team_pages_recheck(uuid)', 'app.sweep_empty_team_pages(integer)',
                          'app.booking_team_page_managers(uuid, uuid)', 'app.booking_team_pages_first_recheck(uuid)']) f
            where has_function_privilege(r, f, 'execute')`,
        )
      ).rows.map((x) => x.f),
    );
    expect(callable).toEqual([]);
  });
});

/** Review of 427e3d9d: a bulk change rechecks a business once per transaction, not once per row. */
describe("team booking pages with no reps: a bulk change (CAL-15)", () => {
  const MEMBERS = 200;
  const PAGES = 50;

  it(`a team of ${MEMBERS} removed at once with ${PAGES} team pages commits well under 8 s and tells each page once`, async () => {
    const owner = await createUser("np-bulk-owner");
    const org = await createOrg(owner.id, "עסק גדול");
    const team = await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"booking_page\": true, \"booking_team_pages\": true}' where organization_id = $1", [org]);
      // the business's working hours, so every member is a rep with hours
      await q(
        `insert into public.org_calendar_settings (organization_id, working_hours) values ($1, $2)
         on conflict (organization_id) do update set working_hours = excluded.working_hours`,
        [org, JSON.stringify(hours("09:00", "17:00"))],
      );
      return (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'כולם') returning id", [org])).rows[0].id;
    });
    const type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes) values ($1, 'שיחה', 30) returning id", [org])).rows[0].id,
    );
    // set up past the triggers (seats, quotas): the members, their team rows and the pages
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        `with u as (
           insert into auth.users (email) select 'np-bulk-' || g || '-' || gen_random_uuid() || '@example.test' from generate_series(1, $2) g returning id
         ), m as (
           insert into public.memberships (organization_id, user_id, role) select $1, u.id, 'member' from u returning user_id
         )
         insert into public.team_members (organization_id, team_id, user_id) select $1, $3, m.user_id from m`,
        [org, MEMBERS, team],
      );
      await q(
        `insert into public.booking_pages (organization_id, title, meeting_type_id, team_id)
         select $1, 'דף ' || g, $2, $3 from generate_series(1, $4) g`,
        [org, type, team, PAGES],
      );
    });
    const started = Date.now();
    await asUser(owner.id, (q) => q("delete from public.team_members where team_id = $1", [team]));
    const took = Date.now() - started;
    expect(took).toBeLessThan(3000);
    // every page emptied once: one notice per page to the owner (the only recipient), and every page marked
    const n = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.notifications where organization_id = $1 and title = $2", [org, TITLE])).rows[0].n);
    expect(n).toBe(PAGES);
    const marked = await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.booking_team_page_empty_marks where organization_id = $1 and empty_since is not null", [org])).rows[0].n);
    expect(marked).toBe(PAGES);
  });
});
