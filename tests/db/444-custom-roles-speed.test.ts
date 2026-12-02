import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRM-03 (migration 021437): the restrictive policies read the caller's limits as sets once per statement (021280's
 * pattern), so a list of a large business stays within test 371's bounds with a custom role, and a member without one
 * pays only an empty set. 40,000 leads in 'org' visibility, analyzed first (021144's rule).
 */
describe("custom roles on a large business (PRM-03)", () => {
  let owner: U, plain: U, teamOnly: U, subOnly: U;
  let org: string;
  const LEADS = 40000;
  const BOUND_MS = 3000;
  const SORT_BOUND_MS = 8000;

  beforeAll(async () => {
    owner = await createUser("crs-owner");
    org = await createOrg(owner.id, "עסק גדול");
    plain = await addMember(org, owner.id, "member", "crs-plain");
    teamOnly = await addMember(org, owner.id, "member", "crs-team");
    subOnly = await addMember(org, owner.id, "member", "crs-sub");
    const others: U[] = [];
    for (let i = 0; i < 6; i += 1) others.push(await addMember(org, owner.id, "member", `crs-m${i}`));
    let roleTeam = "";
    let roleSub = "";
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true}' where organization_id = $1", [org]);
      const team = async (name: string, parent: string | null) =>
        (await q<{ id: string }>("insert into public.teams (organization_id, name, parent_team_id) values ($1, $2, $3) returning id", [org, name, parent])).rows[0].id;
      const parent = await team("ראשי", null);
      const teams = [await team("א", parent), await team("ב", parent), await team("ג", null)];
      await q("insert into public.team_members (organization_id, team_id, user_id) values ($1, $2, $3), ($1, $4, $5)", [org, teams[0], teamOnly.id, parent, subOnly.id]);
      const owners = [plain, teamOnly, subOnly, ...others];
      const status = await defaultLeadStatus(org);
      await q("set local session_replication_role = replica");
      await q(
        `insert into public.leads (organization_id, status_id, full_name, email, owner_id, team_id, created_at)
         select $1, $2, 'ליד ' || g, 'l' || g || '@example.test', ($3::uuid[])[1 + g % $5], ($4::uuid[])[1 + g % 3], now() - g * interval '1 minute'
           from generate_series(1, $6) g`,
        [org, status, owners.map((o) => o.id), teams, owners.length, LEADS],
      );
      await q("set local session_replication_role = origin");
    });
    roleTeam = await asUser(owner.id, async (q) => (await q<{ id: string }>(
      "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'צוות', 'member', '{\"lead\": {\"view\": \"team\"}}') returning id", [org])).rows[0].id);
    roleSub = await asUser(owner.id, async (q) => (await q<{ id: string }>(
      "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'תתי-צוות', 'member', '{\"lead\": {\"view\": \"team_sub\"}}') returning id", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, teamOnly.id, roleTeam]));
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, subOnly.id, roleSub]));
    // (review M5) a timeline: 20,000 notes on 2,000 of the leads, read through the activities policy row by row
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        `insert into public.activities (organization_id, type, body, lead_id, created_at)
         select $1, 'note', 'הערה ' || g, l.id, now() - g * interval '1 second'
           from (select id, row_number() over (order by id) as n from public.leads where organization_id = $1 order by id limit 2000) l
           cross join generate_series(1, 10) g`,
        [org],
      );
      await q("set local session_replication_role = origin");
    });
    await asAdmin((q) => q("analyze public.leads, public.activities, public.team_members, public.teams, public.memberships, public.custom_roles, public.profiles"));
  });

  const timed = async (who: U, sql: string) => {
    const started = Date.now();
    const rows = await asUser(who.id, async (q) => (await q<{ n: string }>(sql, [org])).rows, { aal: "aal1" });
    return { took: Date.now() - started, rows };
  };

  it.each([
    ["member without a custom role", () => plain, LEADS],
    // team א (g % 3 = 0) and their own leads (g % 9 = 1, all in team ב)
    ["member with view = team", () => teamOnly, 13333 + 4445],
    // the parent team's sub-teams א and ב (g % 3 in 0, 1) and their own leads (g % 9 = 2, all in team ג)
    ["member with view = team and sub-teams", () => subOnly, 13333 + 13334 + 4445],
  ])("%s: count, first page, search and owner sort within the bound", async (name, who, expected) => {
    const count = await timed(who(), "select count(*) as n from public.leads where organization_id = $1 and deleted_at is null");
    const page = await timed(who(), "select id as n from public.leads where organization_id = $1 and deleted_at is null order by created_at desc, id desc limit 51");
    const search = await timed(who(), "select id as n from public.leads x where organization_id = $1 and deleted_at is null and public.search_text(x) like '%77%' order by created_at desc, id desc limit 51");
    const sorted = await timed(who(), "select id as n from public.leads x where organization_id = $1 and deleted_at is null order by public.sort_owner(x) nulls last, id limit 51");
    console.info(`PRM-03 ${name}: count ${count.took} ms, page ${page.took} ms, search ${search.took} ms, sort_owner ${sorted.took} ms`);
    expect(Math.abs(Number(count.rows[0].n) - expected)).toBeLessThanOrEqual(0);
    expect(page.rows).toHaveLength(51);
    expect(count.took).toBeLessThan(BOUND_MS);
    expect(page.took).toBeLessThan(BOUND_MS);
    expect(search.took).toBeLessThan(BOUND_MS);
    expect(sorted.took).toBeLessThan(SORT_BOUND_MS);
    // (review M5) one lead's timeline and a page of the newest notes, each row judged by the activities policy
    const lead = (await asAdmin((q) => q<{ id: string }>("select id from public.leads where organization_id = $1 order by id limit 1", [org]))).rows[0].id;
    const timeline = await timed(who(), `select id as n from public.activities where organization_id = $1 and lead_id = '${lead}' order by created_at desc limit 100`);
    const notes = await timed(who(), "select id as n from public.activities where organization_id = $1 order by created_at desc limit 200");
    console.info(`PRM-03 ${name}: timeline ${timeline.took} ms, newest notes ${notes.took} ms`);
    expect(timeline.took).toBeLessThan(BOUND_MS);
    expect(notes.took).toBeLessThan(BOUND_MS);
  });
});
