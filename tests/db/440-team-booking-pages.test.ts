import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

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
  let owner: U, manager: U, repA: U, repB: U, repC: U, viewer: U, loner: U, outsider: U, adminRep: U, mgr2: U, parentMgr: U, support: U, subRep: U, tieX: U, tieY: U;
  let org: string, otherOrg: string, team: string, viewerTeam: string, otherTeam: string, parentTeam: string, type: string;
  let bTenToken = "";
  let pageId: string, token: string;
  const target = dayAhead(4);
  const day2 = dayAhead(5);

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
    adminRep = await addMember(org, owner.id, "admin", "tb-admin");
    mgr2 = await addMember(org, owner.id, "manager", "tb-mgr2");
    parentMgr = await addMember(org, owner.id, "manager", "tb-parent");
    support = await createUser("tb-support");
    subRep = await addMember(org, owner.id, "member", "tb-sub");
    tieX = await addMember(org, owner.id, "member", "tb-tie-x");
    tieY = await addMember(org, owner.id, "member", "tb-tie-y");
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
      await q("update public.profiles set working_hours = $2, timezone = null where id = any($1::uuid[])", [[repA.id, repC.id, viewer.id, loner.id, tieX.id, tieY.id], JSON.stringify(hours("09:00", "17:00"))]);
      await q("update public.profiles set working_hours = $2, timezone = null where id = $1", [repB.id, JSON.stringify(hours("09:00", "12:00"))]);
      // repC is away on the target day; the manager has no working hours (the business has none either)
      await q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on) values ($1, $2, $3, $3)", [org, repC.id, target]);
      team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).rows[0].id;
      viewerTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'צופים') returning id", [org])).rows[0].id;
      otherTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'אחר') returning id", [otherOrg])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, viewerTeam, loner.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, viewerTeam, viewer.id]);
      for (const u of [repA, repB, repC, viewer]) await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, u.id]);
      // the manager is in the team too (a rep of their own page, but with no hours, so never offered)
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, team, manager.id]);
      // an admin and another manager in the team, without hours: reps (owner (614) ב), never offered
      for (const u of [adminRep, mgr2]) await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, team, u.id]);
      // a manager of the team above
      parentTeam = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'אזור') returning id", [org])).rows[0].id;
      await q("update public.teams set parent_team_id = $2 where id = $1", [team, parentTeam]);
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true)", [org, parentTeam, parentMgr.id]);
      // two levels below the team, a member-role rep with no hours (counted, never offered; owner (608) ב)
      const sub1 = (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, 'צפון', $2) returning id", [org, team])).rows[0].id;
      const sub2 = (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, 'חיפה', $2) returning id", [org, sub1])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, sub2, subRep.id]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]);
    });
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
    // the manager and the owner see it
    const seen = (u: U) => asUser(u.id, async (q) => (await q<{ id: string }>("select id from public.booking_pages where id = $1", [pageId])).rows.length);
    // owner (613) ב: the page's reps read it (a sub-team's rep too); others do not
    expect(await seen(repA)).toBe(1);
    expect(await seen(subRep)).toBe(1);
    expect(await seen(loner)).toBe(0);
    expect(await seen(adminRep)).toBe(1); // an admin reads every page anyway
    expect(await seen(mgr2)).toBe(1); // a manager in the team (not its manager): a rep, reads it
    expect(await seen(manager)).toBe(1);
    expect(await seen(owner)).toBe(1);
    // the manager edits it; a rep's update finds nothing
    const renamed = await asUser(manager.id, async (q) => (await q("update public.booking_pages set title = 'תור לצוות המכירות' where id = $1 returning id", [pageId])).rows.length);
    expect(renamed).toBe(1);
    expect(await asUser(repA.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1 returning id", [pageId])).rows.length)).toBe(0);
    // a manager of the team above manages it too; a viewer sees nothing and changes nothing
    expect(await seen(parentMgr)).toBe(1);
    expect(await asUser(parentMgr.id, async (q) => (await q("update public.booking_pages set intro = 'תורים לצוות' where id = $1 returning id", [pageId])).rows.length)).toBe(1);
    expect(await seen(viewer)).toBe(0);
    expect(await asUser(viewer.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1 returning id", [pageId])).rows.length)).toBe(0);
    expect((await pgError(insertPage(viewer, { team_id: team }))).code).toBe("42501");
    // a support session reads as a viewer: it neither changes nor makes a team page
    await asAdmin((q) => q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [org]));
    await asMfaUser(support.id, (q) => q("select public.platform_open_support($1)", [org]));
    try {
      expect(await asMfaUser(support.id, async (q) => (await q("update public.booking_pages set title = 'x' where id = $1 returning id", [pageId])).rows.length)).toBe(0);
      const err = await pgError(
        asMfaUser(support.id, (q) => q("insert into public.booking_pages (organization_id, team_id, title, meeting_type_id, is_active) values ($1, $2, 'x', $3, false)", [org, team, type])),
      );
      expect(err.code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.support_access_grants set revoked_at = now() where organization_id = $1", [org]));
    }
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

  it("who counts is decided by the team, not by who made the page (owner (614) ב), judged live", async () => {
    const reps = (id: string) =>
      asAdmin(async (q) => (await q<{ r: string }>("select r from public.booking_pages p, app.booking_page_reps(p) r where p.id = $1 order by r", [id])).rows.map((x) => x.r));
    // every active non-viewer of the team and its sub-teams: members, the team's manager, an admin and another manager
    const everyone = [repA.id, repB.id, repC.id, manager.id, adminRep.id, mgr2.id, subRep.id].sort();
    expect(await reps(pageId)).toEqual(everyone);
    // the same on a page an owner made, and on one the parent team's manager made (the team's own manager included)
    const ownerPage = await insertPage(owner, { team_id: team, title: "תור של הבעלים" });
    expect(await reps(ownerPage.id)).toEqual(everyone);
    const parentPage = await insertPage(parentMgr, { team_id: team, title: "תור של האזור" });
    expect(await reps(parentPage.id)).toEqual(everyone);
    expect(await reps(parentPage.id)).toContain(manager.id);
    // the team's manager manages both pages as before
    for (const id of [ownerPage.id, parentPage.id]) {
      expect(await asUser(manager.id, async (q) => (await q("update public.booking_pages set intro = 'x' where id = $1 returning id", [id])).rows.length)).toBe(1);
    }
    // live: a rep made a viewer leaves at once
    await asAdmin((q) => q("update public.memberships set role = 'viewer', seat_type = 'view' where organization_id = $1 and user_id = $2", [org, repC.id]));
    try {
      expect(await reps(pageId)).toEqual(everyone.filter((id) => id !== repC.id));
    } finally {
      await asAdmin((q) => q("update public.memberships set role = 'member', seat_type = 'full' where organization_id = $1 and user_id = $2", [org, repC.id]));
    }
    expect(await reps(pageId)).toEqual(everyone);
    await asUser(owner.id, (q) => q("delete from public.booking_pages where id = any($1::uuid[])", [[ownerPage.id, parentPage.id]]));
  });

  it("a booking goes to the free rep with the fewest upcoming meetings, skipping a busy rep (owner (610) ג)", async () => {
    // upcoming: A organizes two planned meetings (10:00 and 15:00), B none
    expect(await book(token, at(target, "09:00"), "0501111001")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "09:00"))).toBe(repB.id);
    // B 1, A 2: B again
    expect(await book(token, at(target, "11:00"), "0501111002")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "11:00"))).toBe(repB.id);
    // 10:00: A is busy, so B
    const bTen = await book(token, at(target, "10:00"), "0501111003");
    expect(bTen).toMatchObject({ status: "booked" });
    bTenToken = bTen.manage_token as string;
    expect(await meetingOwner(at(target, "10:00"))).toBe(repB.id);
    // 13:00: only A works then, whatever the load
    expect(await book(token, at(target, "13:00"), "0501111004")).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "13:00"))).toBe(repA.id);
    // a new lead belongs to the rep who got the meeting; the confirmation names that rep
    const lead = await asAdmin(async (q) =>
      (await q<{ owner_id: string }>("select l.owner_id from public.meetings m join public.leads l on l.organization_id = m.organization_id and l.id = m.lead_id where m.organization_id = $1 and m.starts_at = $2", [org, at(target, "13:00")])).rows[0],
    );
    expect(lead.owner_id).toBe(repA.id);
    // what is left: 09:00 and 11:00 with A; 10:00 and 13:00 are gone (no other rep free)
    const day = (await slotsOf(token)).filter((s) => s.startsWith(target));
    expect(day).toEqual(["09:00", "11:00", "12:00", "14:00", "16:00"].map((h) => at(target, h)));
  });

  it("an equal load goes by the turn table, not by user id; a block and a cancelled meeting are not load", async () => {
    const tieTeam = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'תמיכה') returning id", [org])).rows[0].id;
      for (const u of [tieX, tieY]) await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [org, id, u.id]);
      return id;
    });
    const tiePage = await insertPage(owner, { team_id: tieTeam, title: "תמיכה" });
    const [low, high] = [tieX.id, tieY.id].sort();
    const ownerAt = (startsAt: string) =>
      asAdmin(async (q) => (await q<{ o: string }>("select owner_id as o from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned' and owner_id = any($3::uuid[])", [org, startsAt, [low, high]])).rows[0]?.o);
    // the lower id carries one upcoming meeting, so the first booking goes to the higher id
    const extra = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id) values ($1, 'עומס', $2, $3, $4) returning id", [org, at(dayAhead(9), "09:00"), at(dayAhead(9), "10:00"), low])).rows[0].id,
    );
    // a blocked time and a cancelled meeting of the higher id do not count
    await asAdmin(async (q) => {
      await q("insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id, is_block, reminder_minutes) values ($1, 'חסום', $2, $3, $4, true, null)", [org, at(dayAhead(9), "11:00"), at(dayAhead(9), "12:00"), high]);
      await q("insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id, status) values ($1, 'בוטלה', $2, $3, $4, 'cancelled')", [org, at(dayAhead(9), "13:00"), at(dayAhead(9), "14:00"), high]);
    });
    const d = dayAhead(7);
    expect(await book(tiePage.token, at(d, "09:00"), "0501116001")).toMatchObject({ status: "booked" });
    expect(await ownerAt(at(d, "09:00"))).toBe(high);
    // the extra meeting cancelled: one each; the turn of the higher id is newer, so the lower id is next...
    await asAdmin((q) => q("update public.meetings set status = 'cancelled' where id = $1", [extra]));
    expect(await book(tiePage.token, at(d, "10:00"), "0501116002")).toMatchObject({ status: "booked" });
    expect(await ownerAt(at(d, "10:00"))).toBe(low);
    // ...and now, one each again, the higher id's turn is the older: the higher id, though the lower id sorts first
    expect(await book(tiePage.token, at(d, "11:00"), "0501116003")).toMatchObject({ status: "booked" });
    expect(await ownerAt(at(d, "11:00"))).toBe(high);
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

  it("a change keeps its rep when that rep is free then, without moving the turns", async () => {
    // day2: A, B and C all work 09:00-12:00; C has no upcoming meeting, so C takes it
    const first = await book(token, at(day2, "09:00"), "0501113001");
    expect(await meetingOwner(at(day2, "09:00"))).toBe(repC.id);
    // C becomes the busiest: the load rule alone would now pick A or B
    await asAdmin(async (q) => {
      for (const h of ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"])
        await q("insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id) values ($1, 'עומס', $2, $3, $4)", [org, at(dayAhead(10), h), at(dayAhead(10), h).replace(":00:00", ":30:00"), repC.id]);
    });
    const turnOf = (u: string) =>
      asAdmin(async (q) => (await q<{ t: Date }>("select last_at as t from app.booking_team_turns where page_id = $1 and user_id = $2", [pageId, u])).rows[0]?.t?.toISOString());
    const before = await turnOf(repC.id);
    const moved = await asService(async (q) => (await q<{ r: Reply }>("select public.booking_manage_change($1, $2, null) as r", [first.manage_token, at(day2, "11:00")])).rows[0].r);
    expect(moved).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(day2, "11:00"))).toBe(repC.id);
    expect(await turnOf(repC.id)).toBe(before);
  });

  it("a change goes to another rep when its own is not free then; the old meeting is cancelled and both are told", async () => {
    const oldId = await asAdmin(async (q) =>
      (await q<{ id: string }>("select id from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned' and owner_id = $3", [org, at(target, "10:00"), repB.id])).rows[0].id,
    );
    // 16:00: B has no hours then, C is away; A is free
    const moved = await asService(async (q) => (await q<{ r: Reply }>("select public.booking_manage_change($1, $2, null) as r", [bTenToken, at(target, "16:00")])).rows[0].r);
    expect(moved).toMatchObject({ status: "booked" });
    expect(await meetingOwner(at(target, "16:00"))).toBe(repA.id);
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.meetings where id = $1", [oldId])).rows[0].s)).toBe("cancelled");
    const told = await asAdmin(async (q) =>
      (await q<{ u: string }>("select user_id as u from public.notifications where entity_id = $1 and type = 'meeting_cancelled' order by user_id", [oldId])).rows.map((r) => r.u),
    );
    expect(told).toEqual([repA.id, repB.id].sort());
  });

  it("two customers racing for the one free rep: one is booked, the other gets slot_taken", async () => {
    // 14:00 on the target day is A's only (the earlier booking there moved to 12:00)
    const results = await Promise.all([book(token, at(target, "14:00"), "0501114001"), book(token, at(target, "14:00"), "0501114002")]);
    expect(results.map((r) => r.status).sort()).toEqual(["booked", "slot_taken"]);
    expect(await asAdmin(async (q) => (await q("select 1 from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned'", [org, at(target, "14:00")])).rows.length)).toBe(1);
  });

  it("CAL-12: the customer messages of a team-page booking are about the picked rep's meeting", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"meeting_reminders\": true}' where organization_id = $1", [org]));
    await asUser(owner.id, async (q) => {
      const updated = await q("update public.org_message_settings set meeting_confirm = true where organization_id = $1", [org]);
      if (updated.rowCount === 0) await q("insert into public.org_message_settings (organization_id, meeting_confirm) values ($1, true)", [org]);
    });
    try {
      expect(await book(token, at(day2, "10:00"), "0501115001")).toMatchObject({ status: "booked" });
      const meeting = await asAdmin(async (q) =>
        (await q<{ id: string; owner_id: string }>("select id, owner_id from public.meetings where organization_id = $1 and starts_at = $2 and status = 'planned'", [org, at(day2, "10:00")])).rows[0],
      );
      expect([repA.id, repB.id, repC.id]).toContain(meeting.owner_id);
      const rows = await asAdmin(async (q) => (await q<{ meeting_id: string; kind: string }>("select meeting_id, kind from app.meeting_customer_messages where organization_id = $1 and kind = 'confirm' and meeting_id = $2", [org, meeting.id])).rows);
      expect(rows).toHaveLength(1);
      // a queued job (if any) names that meeting
      const jobs = await asAdmin(async (q) => (await q<{ m: string }>("select payload ->> 'meeting_id' as m from app.jobs where organization_id = $1 and payload ? 'meeting_id'", [org])).rows.map((r) => r.m));
      for (const m of jobs) expect(m).toBe(meeting.id);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_message_settings set meeting_confirm = false where organization_id = $1", [org]));
      await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where organization_id = $1 and status in ('queued', 'failed', 'running')", [org]));
    }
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

  // RVW-167 (weekly review 2026-12-07): the managers who manage the page (its team's and the team above's, by role) and the
  // owners and admins; never a null rep
  it("a page closed for too many failed attempts tells the managers who manage it, the owners and admins, never a null rep", async () => {
    await asAdmin(async (q) => {
      await q("insert into app.booking_requests (page_id, organization_id, outcome) select $1, $2, 'refused' from generate_series(1, 200)", [pageId, org]);
      await q("select app.booking_page_close_check(p) from public.booking_pages p where p.id = $1", [pageId]);
    });
    const told = await asAdmin(async (q) =>
      (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'דף קביעת תור נסגר לשעה' order by user_id", [org])).rows.map((r) => r.user_id),
    );
    expect(told.sort()).toEqual([owner.id, adminRep.id, manager.id, parentMgr.id].sort());
    expect(await publicPage(token)).toEqual({ unavailable: true });
  });

  it("a manager can take themselves out of team pages, for themselves only and per business (owner (614) ב)", async () => {
    const reps = () =>
      asAdmin(async (q) => (await q<{ r: string }>("select r from public.booking_pages p, app.booking_page_reps(p) r where p.id = $1 order by r", [pageId])).rows.map((x) => x.r));
    const optOut = (by: U, forUser: U, o = org) => asUser(by.id, (q) => q("insert into public.booking_team_optouts (organization_id, user_id) values ($1, $2)", [o, forUser.id]));
    // the page was closed for an hour by the test above: open it again
    await asAdmin((q) => q("update app.booking_page_closures set closed_until = now() - interval '1 second' where page_id = $1", [pageId]));
    // the other manager works only 18:00-20:00, when no one else of the team does
    await asAdmin((q) => q("update public.profiles set working_hours = $2, timezone = null where id = $1", [mgr2.id, JSON.stringify(hours("18:00", "20:00"))]));
    expect((await slotsOf(token)).filter((x) => x.startsWith(day2))).toContain(at(day2, "18:00"));
    // nobody may take someone else out, and only a manager may take themselves out
    expect((await pgError(optOut(repA, mgr2))).code).toBe("42501");
    expect((await pgError(optOut(manager, mgr2))).code).toBe("42501");
    expect((await pgError(optOut(owner, mgr2))).code).toBe("42501");
    for (const u of [repA, adminRep, owner, viewer]) expect((await pgError(optOut(u, u))).code, u.email).toBe("42501");
    // the manager takes themselves out: not a rep, no times, no bookings
    await optOut(mgr2, mgr2);
    expect(await reps()).not.toContain(mgr2.id);
    expect((await slotsOf(token)).filter((x) => x.startsWith(day2))).not.toContain(at(day2, "18:00"));
    expect(await book(token, at(day2, "18:00"), "0501117001")).toEqual({ status: "invalid_time" });
    // the row: the person and owners/admins read it; other people do not; nobody changes it
    const sees = (u: U) => asUser(u.id, async (q) => (await q("select 1 from public.booking_team_optouts where organization_id = $1 and user_id = $2", [org, mgr2.id])).rows.length);
    expect(await sees(mgr2)).toBe(1);
    expect(await sees(adminRep)).toBe(1);
    expect(await sees(repA)).toBe(0);
    expect(await sees(manager)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2 returning id", [org, mgr2.id])).rows.length)).toBe(0);
    expect(await asUser(adminRep.id, async (q) => (await q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2 returning id", [org, mgr2.id])).rows.length)).toBe(0);
    // per business: the same person as a manager of another business is still a rep there
    const elsewhere = await asAdmin(async (q) => {
      await q("insert into public.memberships (organization_id, user_id, role) values ($1, $2, 'manager')", [otherOrg, mgr2.id]);
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3)", [otherOrg, otherTeam, mgr2.id]);
      return (await q<{ r: string }>("select r from app.booking_team_reps($1, $2) r", [otherOrg, otherTeam])).rows.map((x) => x.r);
    });
    expect(elsewhere).toContain(mgr2.id);
    // the choice counts only while a manager: made a member, they count again
    await asAdmin((q) => q("update public.memberships set role = 'member' where organization_id = $1 and user_id = $2", [org, mgr2.id]));
    try {
      expect(await reps()).toContain(mgr2.id);
    } finally {
      await asAdmin((q) => q("update public.memberships set role = 'manager' where organization_id = $1 and user_id = $2", [org, mgr2.id]));
    }
    // back in by their own choice
    expect(await asUser(mgr2.id, async (q) => (await q("delete from public.booking_team_optouts where organization_id = $1 and user_id = $2 returning id", [org, mgr2.id])).rows.length)).toBe(1);
    expect(await reps()).toContain(mgr2.id);
  });
});
