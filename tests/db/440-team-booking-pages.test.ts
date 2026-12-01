import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Reply = Record<string, unknown>;

const DAY = 86_400_000;
const hours = (start: string, end: string) => Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start, end }]]));
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00Z`).toISOString();

/**
 * CAL-15: a booking page for a team. The customer sees the union of the free times of the team's reps (working hours,
 * leave, meetings with buffers: the CAL-10 rule per rep), and a booking goes to one free rep by round robin. The public
 * functions, their limits and their not-found rule stay those of CAL-10; only owners, admins and the team's manager
 * manage a team page; plan flag booking_team_pages and quota max_booking_team_pages.
 */
describe("team booking pages (CAL-15)", () => {
  let owner: U, manager: U, repA: U, repB: U, repC: U, viewer: U, loner: U, outsider: U;
  let org: string, otherOrg: string, team: string, viewerTeam: string, otherTeam: string, type: string;
  let pageId: string, token: string;
  const target = dayAhead(4);
  const sorted: string[] = [];

  const publicPage = (t: string, from: string | null = target) =>
    asService(async (q) => (await q<{ r: Reply }>("select public.booking_page_public($1, $2) as r", [t, from])).rows[0].r);
  const slotsOf = async (t: string) => ((await publicPage(t)).slots as string[]).map((s) => new Date(s).toISOString());
  const book = (t: string, startsAt: string, phone: string, ip: string | null = null, spam = false) =>
    asService(async (q) =>
      (
        await q<{ r: Reply }>("select public.booking_submit($1, $2, $3, $4, null, $5) as r", [
          t,
          startsAt,
          JSON.stringify({ full_name: "לקוח צוות", phone }),
          ip,
          spam,
        ])
      ).rows[0].r,
    );
  const meetingOwner = (startsAt: string) =>
    asAdmin(async (q) => (await q<{ o: string }>("select owner_id as o from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned' and title <> 'תפוס'", [org, startsAt])).rows[0]?.o);
  const insertPage = (by: U, row: Record<string, unknown>) =>
    asUser(by.id, async (q) => {
      const full: Record<string, unknown> = { organization_id: org, title: "תור לצוות", meeting_type_id: type, min_notice_minutes: 0, slot_step_minutes: 60, ...row };
      const cols = Object.keys(full);
      return (await q<{ id: string; token: string }>(`insert into public.booking_pages (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id, token`, Object.values(full))).rows[0];
    });

  beforeAll(async () => {
    owner = await createUser("tb-owner");
    org = await createOrg(owner.id, "עסק הצוות");
    manager = await addMember(org, owner.id, "manager", "tb-manager");
    repA = await addMember(org, owner.id, "member", "tb-a");
    repB = await addMember(org, owner.id, "member", "tb-b");
    repC = await addMember(org, owner.id, "member", "tb-c");
    viewer = await addMember(org, owner.id, "viewer", "tb-viewer");
    loner = await addMember(org, owner.id, "member", "tb-loner");
    outsider = await createUser("tb-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      for (const o of [org, otherOrg]) {
        await q("update public.organizations set timezone = 'UTC' where id = $1", [o]);
        await q(
          `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
           values ($1, '{}', false, false, '{}')
           on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
          [o],
        );
        await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"booking_page\": true, \"booking_team_pages\": true}' where organization_id = $1", [o]);
      }
      await q("update public.profiles set working_hours = $2, timezone = null where id = any($1::uuid[])", [[repA.id, repC.id, viewer.id, loner.id], JSON.stringify(hours("09:00", "17:00"))]);
      await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [repB.id, JSON.stringify(hours("09:00", "12:00"))]);
      // repC is away on the target day; the manager has no working hours (the business has none either)
      await q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, $3, $3)", [org, repC.id, target]);
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).rows[0].id;
      viewerTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צופים') returning id", [org])).rows[0].id;
      otherTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'אחר') returning id", [otherOrg])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, viewerTeam, loner.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, viewerTeam, viewer.id]);
      for (const u of [repA, repB, repC, viewer]) await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, u.id]);
      // the manager is in the team too (a rep, but with no hours, so never offered)
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
    });
    sorted.push(...[repA.id, repB.id].sort());
    type = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes) values ($1, 'שיחת היכרות', 60, 0, 0) returning id", [org])).rows[0].id,
    );
    // repA is busy 10:00-11:00 and 15:00-16:00 on the target day
    await asUser(repA.id, async (q) => {
      for (const [s, e] of [
        ["10:00", "11:00"],
        ["15:00", "16:00"],
      ])
        await q("insert into public.meetings (organization_id, title, starts_at, ends_at) values ($1, 'תפוס', $2, $3)", [org, at(target, s), at(target, e)]);
    });
    const page = await insertPage(manager, { team_id: team });
    pageId = page.id;
    token = page.token;
  });

  it("only owners, admins and the team's manager make and see a team page", async () => {
    expect(pageId).toBeTruthy();
    // a rep of the team, a member who manages another team's people, a member: refused by RLS
    for (const u of [repA, loner]) expect((await pgError(insertPage(u, { team_id: team }))).code, u.email).toBe("42501");
    // the team's reps do not see it; the manager and the owner do
    const seen = (u: U) => asUser(u.id, async (q) => (await q<{ id: string }>("select id from public.booking_pages where id = $1", [pageId])).rows.length);
    expect(await seen(repA)).toBe(0);
    expect(await seen(loner)).toBe(0);
    expect(await seen(manager)).toBe(1);
    expect(await seen(owner)).toBe(1);
    // the manager edits it; a rep's update finds nothing
    const renamed = await asUser(manager.id, async (q) => (await q("update public.booking_pages set title = 'תור לצוות המכירות' where id = $1 returning id", [pageId])).rows.length);
    expect(renamed).toBe(1);
    expect(await asUser(repA.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1 returning id", [pageId])).rows.length)).toBe(0);
    // a page is a rep's or a team's, never both; a page never changes kind
    expect((await pgError(insertPage(owner, { team_id: team, user_id: repA.id }))).code).toBe("23514");
    expect((await pgError(asUser(owner.id, (q) => q("update public.booking_pages set user_id = $2 where id = $1", [pageId, repA.id])))).code).toBe("23514");
    expect((await pgError(asUser(owner.id, (q) => q("update public.booking_pages set team_id = null where id = $1", [pageId])))).code).toBe("42501");
  });

  it("no cross-business access: another business's team, and another business's people, see and reach nothing", async () => {
    // a team of another business: no rep of it counts here (switched on), and the composite key refuses it (off)
    expect((await pgError(insertPage(owner, { team_id: otherTeam }))).hint).toBe("booking_page:team_empty");
    expect((await pgError(insertPage(owner, { team_id: otherTeam, is_active: false }))).code).toBe("23503");
    // the other business's owner sees nothing and cannot point a page of theirs at this team
    expect(await asUser(outsider.id, async (q) => (await q("select id from public.booking_pages where id = $1", [pageId])).rows.length)).toBe(0);
    const otherType = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.meeting_types where organization_id = $1 limit 1", [otherOrg])).rows[0].id);
    const err = await pgError(
      asUser(outsider.id, (q) =>
        q("insert into public.booking_pages (organization_id, team_id, title, meeting_type_id, is_active) values ($1, $2, 'x', $3, false)", [otherOrg, team, otherType]),
      ),
    );
    expect(err.code).toBe("23503");
    // the rule itself: a manager of this business manages nothing in the other
    const manages = await asUser(manager.id, async (q) =>
      (await q<{ a: boolean; b: boolean }>("select app.booking_manages_team_page($1, $2) as a, app.booking_manages_team_page($3, $4) as b", [org, team, otherOrg, otherTeam])).rows[0],
    );
    expect(manages).toEqual({ a: true, b: false });
  });

  it("the public page shows the union of the reps' free times, without ids", async () => {
    const r = await publicPage(token);
    expect(Object.keys(r).sort()).toEqual(
      ["branch", "brand", "built_with", "business", "from", "intro", "last_day", "meeting", "notice", "questions", "rep", "slots", "time_zone", "title", "today"].sort(),
    );
    // no single rep: the business's display name
    expect(r.rep).toBe("עסק הצוות");
    const text = JSON.stringify(r);
    for (const secret of [pageId, team, repA.id, repB.id, repC.id, manager.id, org, type, repA.email, token]) expect(text).not.toContain(secret);
    const slots = await slotsOf(token);
    const day = slots.filter((s) => s.startsWith(target));
    // 09-12 from both; 10:00 only from B (A is busy); 12-17 from A only, minus A's 15:00 meeting. repC (on leave) and the
    // viewer (not a rep) would have offered 15:00; the manager has no hours.
    expect(day).toEqual(["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "16:00"].map((h) => at(target, h)));
  });

  it("a booking goes to a free rep by round robin, skipping a busy rep", async () => {
    const first = await book(token, at(target, "09:00"), "0501111001");
    expect(first).toMatchObject({ status: "booked" });
    const firstRep = await meetingOwner(at(target, "09:00"));
    // nobody had a turn yet: the first by user id
    expect(firstRep).toBe(sorted[0]);
    // both free at 11:00: the other one's turn
    expect(await book(token, at(target, "11:00"), "0501111002")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "11:00"))).toBe(sorted[1]);
    // 10:00: A is busy, so B even if it is not B's turn
    expect(await book(token, at(target, "10:00"), "0501111003")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "10:00"))).toBe(repB.id);
    // 13:00: only A works then
    expect(await book(token, at(target, "13:00"), "0501111004")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "13:00"))).toBe(repA.id);
    // a new lead belongs to the rep who got the meeting; the confirmation names that rep
    const lead = await asAdmin(async (q) =>
      (await q<{ owner_id: string }>("select l.owner_id from public.meetings m join public.leads l on l.organization_id = m.organization_id and l.id = m.lead_id where m.organization_id = $1 and m.starts_at = $2", [org, at(target, "13:00")])).rows[0],
    );
    expect(lead.owner_id).toBe(repA.id);
    // what is left: 09:00 and 11:00 with the rep who did not take them; 10:00 and 13:00 are gone (no other rep free)
    const day = (await slotsOf(token)).filter((s) => s.startsWith(target));
    expect(day).toEqual(["09:00", "11:00", "12:00", "14:00", "16:00"].map((h) => at(target, h)));
  });

  it("a time no rep can take is refused as before (slot_taken / invalid_time)", async () => {
    // 15:00: A's own meeting; B has no hours; C is on leave
    expect(await book(token, at(target, "15:00"), "0501111005")).toEqual({ status: "slot_taken" });
    // 18:00: no rep works then
    expect(await book(token, at(target, "18:00"), "0501111006")).toEqual({ status: "invalid_time" });
    // 13:00 again: A took it, nobody else is free
    expect(await book(token, at(target, "13:00"), "0501111007")).toEqual({ status: "slot_taken" });
  });

  it("the customer's change re-books through the same rule", async () => {
    const booked = await book(token, at(target, "14:00"), "0501111008");
    expect(await meetingOwner(at(target, "14:00"))).toBe(repA.id);
    const moved = await asService(async (q) =>
      (await q<{ r: Reply }>("select public.booking_manage_change($1, $2, null) as r", [booked.manage_token, at(target, "12:00")])).rows[0].r,
    );
    expect(moved).toMatchObject({ status: "booked" });
    // 12:00: only A works (B ends at 12)
    expect(await meetingOwner(at(target, "12:00"))).toBe(repA.id);
    // the personal page lists the team's times, the meeting itself not blocking
    const manage = await asService(async (q) => (await q<{ r: Reply }>("select public.booking_manage_public($1, $2, null) as r", [moved.manage_token, target])).rows[0].r);
    const change = (manage.change as { slots: string[] }).slots.map((s) => new Date(s).toISOString());
    expect(change).toContain(at(target, "14:00"));
    expect(change).not.toContain(at(target, "15:00"));
  });

  it("the limits are unchanged: 5 attempts per sender in 10 minutes", async () => {
    for (let i = 0; i < 5; i++) expect(await book(token, at(target, "16:00"), "0501112000", "team-sender", true)).toEqual({ status: "spam" });
    expect((await pgError(book(token, at(target, "16:00"), "0501112000", "team-sender"))).hint).toBe("rate_limited");
  });

  it("the plan: the flag and its own quota, apart from the personal pages", async () => {
    const setPlan = (features: Record<string, boolean>, limits: Record<string, number>) =>
      asAdmin((q) => q("update public.subscriptions set feature_overrides = $2, limit_overrides = $3 where organization_id = $1", [org, JSON.stringify(features), JSON.stringify(limits)]));
    try {
      await setPlan({ booking_page: true, booking_team_pages: false }, {});
      expect((await pgError(insertPage(owner, { team_id: team }))).hint).toBe("feature:booking_team_pages");
      // an existing team page answers not found while the flag is off
      expect((await pgError(publicPage(token))).code).toBe("P0002");
      // one team page allowed: the second is refused; a personal page is counted apart
      await setPlan({ booking_page: true, booking_team_pages: true }, { max_booking_team_pages: 1, max_booking_pages: 0, max_booking_pages_per_user: 1 });
      expect((await pgError(insertPage(owner, { team_id: team }))).hint).toBe("limit:max_booking_team_pages");
      const personal = await insertPage(repA, { user_id: repA.id });
      expect(personal.id).toBeTruthy();
    } finally {
      await setPlan({ booking_page: true, booking_team_pages: true }, {});
    }
  });

  it("a team without a usable rep cannot be published", async () => {
    // viewerTeam holds a viewer and loner (who manages it): loner is a rep there; a team of a viewer only is empty
    const onlyViewer = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'רק צופה') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, id, viewer.id]);
      return id;
    });
    expect((await pgError(insertPage(owner, { team_id: onlyViewer }))).hint).toBe("booking_page:team_empty");
    // saved off, it is kept, and answers not found
    const off = await insertPage(owner, { team_id: onlyViewer, is_active: false });
    expect((await pgError(publicPage(off.token))).code).toBe("P0002");
  });

  it("a page closed for too many failed attempts tells the team's manager and the owner, never a null rep", async () => {
    await asAdmin(async (q) => {
      await q("insert into app.booking_requests (page_id, organization_id, outcome) select $1, $2, 'refused' from generate_series(1, 200)", [pageId, org]);
      await q("select app.booking_page_close_check(p) from public.booking_pages p where p.id = $1", [pageId]);
    });
    const told = await asAdmin(async (q) =>
      (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'דף קביעת תור נסגר לשעה' order by user_id", [org])).rows.map((r) => r.user_id),
    );
    expect(told.sort()).toEqual([owner.id, manager.id].sort());
    expect(await publicPage(token)).toEqual({ unavailable: true });
  });
});
