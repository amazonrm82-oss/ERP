import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const DAY = 86_400_000;
const hours = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, [{ start: "08:00", end: "20:00" }]]));
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

/**
 * CAL-15 review: a team page counts at most 25 reps (the first by user id), and on a full team with a busy calendar the
 * public page (a week of the union of the reps' times) and a booking (every rep locked, the round robin) stay far under
 * the hosted statement timeout (8 s). The fixture is analyzed first: unanalyzed estimates hide plans that real statistics
 * pick (021144).
 */
describe("team booking page with a full team (CAL-15 review)", () => {
  let owner: U;
  let org: string;
  let token: string;
  let pageId: string;
  const reps: string[] = [];
  const BOUND_MS = 3000;

  beforeAll(async () => {
    owner = await createUser("tbs-owner");
    org = await createOrg(owner.id, "עסק גדול");
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'UTC' where id = $1", [org]);
      await q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
        [org],
      );
      await q("update public.subscriptions set feature_overrides = '{\"booking_page\": true, \"booking_team_pages\": true}', limit_overrides = '{\"max_users\": 100}' where organization_id = $1", [org]);
    });
    // 30 members in the team (as the server; the invitation path is not under test here), each with hours and meetings
    for (let i = 0; i < 30; i++) reps.push((await createUser(`tbs-rep${i}`)).id);
    await asAdmin(async (q) => {
      await q(
        "insert into public.memberships (organization_id, user_id, role, status, seat_type) select $1, u, 'member', 'active', 'full' from unnest($2::uuid[]) u",
        [org, reps],
      );
      await q("update public.profiles set working_hours = $2, timezone = null where id = any($1::uuid[])", [reps, JSON.stringify(hours)]);
      const team = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'כולם') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id) select $1, $2, u from unnest($3::uuid[]) u", [org, team, reps]);
      // every rep: two meetings a day for the next 30 days, at times that differ by rep
      await q(
        `insert into public.meetings (organization_id, title, starts_at, ends_at, owner_id)
         select $1, 'תפוס', d + make_interval(hours => (8 + (n % 10) + k * 2)::int), d + make_interval(hours => (9 + (n % 10) + k * 2)::int), u
           from unnest($2::uuid[]) with ordinality r(u, n)
           cross join generate_series(current_date::timestamp + interval '1 day', current_date::timestamp + interval '30 days', interval '1 day') g(d)
           cross join generate_series(0, 1) k`,
        [org, reps],
      );
      await q("update public.meetings set created_at = now() - interval '2 days' where organization_id = $1", [org]);
      const type = (await q<{ id: string }>("insert into public.meeting_types (organization_id, name, duration_minutes, buffer_before_minutes, buffer_after_minutes) values ($1, 'פגישה', 30, 15, 15) returning id", [org])).rows[0].id;
      const page = (
        await q<{ id: string; token: string }>(
          "insert into public.booking_pages (organization_id, team_id, title, meeting_type_id, min_notice_minutes, slot_step_minutes, max_days_ahead, created_by) values ($1, $2, 'תור', $3, 0, 15, 60, $4) returning id, token",
          [org, team, type, owner.id],
        )
      ).rows[0];
      token = page.token;
      pageId = page.id;
      await q("analyze public.meetings, public.meeting_participants, public.memberships, public.team_members, public.profiles, public.member_leaves");
    });
  }, 120_000);

  it("only the first 25 reps by user id count", async () => {
    const counted = await asAdmin(async (q) => (await q<{ r: string }>("select r from public.booking_pages p, app.booking_page_reps(p) r where p.id = $1 order by r", [pageId])).rows.map((x) => x.r));
    expect(counted).toEqual([...reps].sort().slice(0, 25));
  });

  it("the public page and a booking stay under the bound", async () => {
    const from = dayAhead(3);
    let started = performance.now();
    const page = await asService(async (q) => (await q<{ r: { slots: string[] } }>("select public.booking_page_public($1, $2, null) as r", [token, from])).rows[0].r);
    const viewTook = performance.now() - started;
    expect(page.slots.length).toBeGreaterThan(0);
    started = performance.now();
    const booked = await asService(async (q) =>
      (
        await q<{ r: { status: string } }>("select public.booking_submit($1, $2, $3, null) as r", [
          token,
          page.slots[0],
          JSON.stringify({ full_name: "לקוח", phone: "0502223333" }),
        ])
      ).rows[0].r,
    );
    const bookTook = performance.now() - started;
    expect(booked.status).toBe("booked");
    expect(viewTook, `view ${Math.round(viewTook)} ms`).toBeLessThan(BOUND_MS);
    expect(bookTook, `booking ${Math.round(bookTook)} ms`).toBeLessThan(BOUND_MS);
    // the booking went to one of the 25
    const ownerId = await asUser(owner.id, async (q) => (await q<{ o: string }>("select owner_id as o from public.meetings where organization_id = $1 and starts_at = $2 and title <> 'תפוס'", [org, page.slots[0]])).rows[0].o);
    expect([...reps].sort().slice(0, 25)).toContain(ownerId);
  });
});
