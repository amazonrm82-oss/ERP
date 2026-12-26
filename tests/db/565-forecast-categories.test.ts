import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type Row = { owner_id: string | null; won_deals: number; won_amount: number; commit_amount: number; likely_amount: number; possible_amount: number };
type Board = { allowed: boolean; partial?: boolean; rows?: Row[] };

/**
 * GOL-05 (migration forecast_categories): deals.forecast_category, set by whoever may edit the deal with the plan key
 * `forecast_categories`, and public.forecast_leaderboard, counted under the caller's own read rights.
 */
describe("forecast categories and the leaderboard (GOL-05)", () => {
  let owner: { id: string };
  let rep: { id: string };
  let rep2: { id: string };
  let outsider: { id: string };
  let org: string;
  let pipelineId: string;
  let openStage: string;
  let wonStage: string;

  const setKey = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('forecast_categories', $2::boolean) where organization_id = $1", [o, on]),
    );
  const newDeal = (userId: string, amount: number, category: string | null = null) =>
    asUser(userId, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, forecast_category) values ($1, 'עסקה', $2, $3, $4, $5) returning id", [org, pipelineId, openStage, amount, category])).rows[0].id,
    );
  const board = (userId: string, period = "month") => asUser(userId, async (q) => (await q<{ b: Board }>("select public.forecast_leaderboard($1, $2) as b", [org, period])).rows[0].b);

  beforeAll(async () => {
    owner = await createUser("gol5-owner");
    outsider = await createUser("gol5-outsider");
    org = await createOrg(owner.id, "עסק עם לוח");
    await createOrg(outsider.id, "עסק אחר");
    rep = await addMember(org, owner.id, "member", "gol5-rep");
    rep2 = await addMember(org, owner.id, "member", "gol5-rep2");
    const pipeline = await defaultPipeline(org);
    pipelineId = pipeline.pipelineId;
    openStage = pipeline.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipeline.stages.find((s) => s.kind === "won")!.id;
  });

  it("a category needs the plan key; clearing never does; only a known category", async () => {
    await setKey(org, false);
    expect((await pgError(newDeal(rep.id, 1000, "commit"))).hint).toBe("feature:forecast_categories");
    const id = await newDeal(rep.id, 1000);
    expect((await pgError(asUser(rep.id, (q) => q("update public.deals set forecast_category = 'likely' where id = $1", [id])))).hint).toBe("feature:forecast_categories");
    await setKey(org, true);
    await asUser(rep.id, (q) => q("update public.deals set forecast_category = 'likely' where id = $1", [id]));
    await setKey(org, false);
    expect((await asUser(rep.id, (q) => q("update public.deals set forecast_category = null where id = $1", [id]))).rowCount).toBe(1);
    await setKey(org, true);
    expect((await pgError(asUser(rep.id, (q) => q("update public.deals set forecast_category = 'maybe' where id = $1", [id])))).code).toBe("23514");
    // another rep's deal is read, not edited (org visibility): nothing changes
    expect((await asUser(rep2.id, (q) => q("update public.deals set forecast_category = 'commit' where id = $1", [id]))).rowCount).toBe(0);
    // a server write is not judged
    await setKey(org, false);
    await asAdmin((q) => q("update public.deals set forecast_category = 'possible' where id = $1", [id]));
    await setKey(org, true);
    await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [id]));
  });

  it("the board counts won deals of the period and open deals by category, under the caller's read rights", async () => {
    await newDeal(rep.id, 10000, "commit");
    await newDeal(rep.id, 3000, "possible");
    await newDeal(rep.id, 999, null);
    const won = await newDeal(rep2.id, 20000);
    await asUser(rep2.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [won, wonStage]));
    await newDeal(rep2.id, 5000, "likely");

    const all = await board(owner.id);
    expect(all.allowed).toBe(true);
    expect(all.partial).toBe(false);
    const byOwner = new Map((all.rows ?? []).map((r) => [r.owner_id, r]));
    expect(byOwner.get(rep2.id)).toMatchObject({ won_deals: 1, won_amount: 20000, likely_amount: 5000 });
    expect(byOwner.get(rep.id)).toMatchObject({ won_deals: 0, commit_amount: 10000, possible_amount: 3000, likely_amount: 0 });
    expect(all.rows?.[0].owner_id).toBe(rep2.id);

    // a rep who sees only their own deals sees only their own amounts, marked partial
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const own = await board(rep.id);
    expect(own.partial).toBe(true);
    expect((own.rows ?? []).map((r) => r.owner_id)).toEqual([rep.id]);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));

    // another business, the key off, an unknown period
    expect(await board(outsider.id)).toEqual({ allowed: false });
    await setKey(org, false);
    expect(await board(owner.id)).toEqual({ allowed: false });
    await setKey(org, true);
    expect((await pgError(board(owner.id, "week"))).hint).toBe("leaderboard:period");
  });
});
