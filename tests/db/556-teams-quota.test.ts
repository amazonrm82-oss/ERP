import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type Usage = { usage: Array<{ key: string; limit: number | null; used: number }> };

/**
 * The `max_teams` plan quota (migration teams_quota): a new team is refused at the plan's limit with hint `limit:max_teams`;
 * a plan without a cap is never refused; an outsider gets RLS's plain 42501, never the quota; teams that already exist over
 * the limit stay and can still be renamed and deleted. The plan page lists the teams against the limit.
 */
describe("teams plan quota", () => {
  let owner: { id: string };
  let outsider: { id: string };
  let org: string;

  const setPlan = (plan: string, limits: object = {}) =>
    asAdmin((q) =>
      q("update public.subscriptions set plan_key = $2, status = 'active', limit_overrides = $3::jsonb where organization_id = $1", [
        org,
        plan,
        JSON.stringify(limits),
      ]),
    );
  const addTeam = (userId: string, name: string) =>
    asUser(userId, async (q) => (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, $2) returning id", [org, name])).rows[0].id);
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: { code?: string; hint?: string }) => e,
    );
  const teamsRow = () =>
    asUser(owner.id, async (q) =>
      (await q<{ u: Usage }>("select public.org_plan_usage($1) as u", [org])).rows[0].u.usage.find((r) => r.key === "max_teams"),
    );

  beforeAll(async () => {
    owner = await createUser("tq-owner");
    outsider = await createUser("tq-outsider");
    org = await createOrg(owner.id, "עסק עם צוותים");
    await createOrg(outsider.id, "עסק של מישהו אחר");
  });

  it("refuses a new team at the plan's limit with the hint, and lists the usage", async () => {
    await setPlan("basic");
    await addTeam(owner.id, "צוות 1");
    await addTeam(owner.id, "צוות 2");
    expect(await teamsRow()).toEqual({ key: "max_teams", limit: 2, used: 2 });
    const error = await failure(addTeam(owner.id, "צוות 3"));
    expect(error?.code).toBe("P0001");
    expect(error?.hint).toBe("limit:max_teams");
  });

  it("never refuses a plan without a cap", async () => {
    await setPlan("pro");
    await addTeam(owner.id, "צוות 3");
    await addTeam(owner.id, "צוות 4");
    expect(await teamsRow()).toEqual({ key: "max_teams", limit: null, used: 4 });
  });

  it("keeps teams over the limit after a downgrade: rename and delete work, only a new team is refused", async () => {
    await setPlan("personal");
    expect(await teamsRow()).toEqual({ key: "max_teams", limit: 0, used: 4 });
    const renamed = await asUser(owner.id, (q) =>
      q("update public.teams set name = 'צוות ראשון' where organization_id = $1 and name = 'צוות 1' returning id", [org]),
    );
    expect(renamed.rowCount).toBe(1);
    const removed = await asUser(owner.id, (q) => q("delete from public.teams where organization_id = $1 and name = 'צוות 4' returning id", [org]));
    expect(removed.rowCount).toBe(1);
    expect((await failure(addTeam(owner.id, "צוות 5")))?.hint).toBe("limit:max_teams");
    expect(await teamsRow()).toEqual({ key: "max_teams", limit: 0, used: 3 });
  });

  // RVW-237: max_teams is a wave 2 key, so a plan that does not hold it falls back to app.plan_key_defaults (0): deliberate
  it("a plan without the max_teams key allows no new team (the wave 2 fallback, 0)", async () => {
    await asAdmin((q) =>
      q(
        `insert into public.plans
         select (jsonb_populate_record(null::public.plans,
                   to_jsonb(p) || jsonb_build_object('key', 'tq-nokey', 'name', 'חבילה בלי מפתח צוותים', 'limits', p.limits - 'max_teams',
                                           'availability', 'hidden', 'is_public', false))).*
           from public.plans p where p.key = 'basic'
         on conflict do nothing`,
      ),
    );
    expect(await asAdmin(async (q) => (await q<{ has: boolean }>("select limits ? 'max_teams' as has from public.plans where key = 'tq-nokey'")).rows[0])).toEqual({ has: false });
    await setPlan("tq-nokey");
    expect((await teamsRow())?.limit).toBe(0);
    expect((await failure(addTeam(owner.id, "צוות בלי מפתח")))?.hint).toBe("limit:max_teams");
    // the extra plan must not outlive this test: tests 89, 91 and 491 list or re-seed every plan
    await setPlan("basic");
    await asAdmin((q) => q("delete from public.plans where key = 'tq-nokey'"));
  });

  it("an override raises the limit", async () => {
    await setPlan("basic", { max_teams: 4 });
    await addTeam(owner.id, "צוות 5");
    expect((await failure(addTeam(owner.id, "צוות 6")))?.hint).toBe("limit:max_teams");
  });

  it("an outsider gets RLS's plain 42501, never this business's quota", async () => {
    const error = await failure(addTeam(outsider.id, "חדירה"));
    expect(error?.code).toBe("42501");
    expect(error?.hint ?? null).toBeNull();
  });
});
