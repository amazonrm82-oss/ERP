import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

/**
 * PLB-02 (migration call_scripts): call scripts and objection answers, a managed list seeded with three defaults; owners
 * and admins write with the plan key `call_scripts`; members read; 200 a business.
 */
describe("call scripts (PLB-02)", () => {
  let owner: { id: string };
  let member: { id: string };
  let outsider: { id: string };
  let org: string;
  let stage: string;

  const setKey = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('call_scripts', $2::boolean) where organization_id = $1", [o, on]),
    );
  const add = (userId: string, title: string, stageId: string | null = null) =>
    asUser(userId, async (q) =>
      (await q<{ id: string }>("insert into public.call_scripts (organization_id, stage_id, kind, title, body) values ($1, $2, 'objection', $3, 'תשובה') returning id", [org, stageId, title])).rows[0].id,
    );

  beforeAll(async () => {
    owner = await createUser("cs-owner");
    outsider = await createUser("cs-outsider");
    org = await createOrg(owner.id, "עסק עם תסריטים");
    await createOrg(outsider.id, "עסק אחר");
    member = await addMember(org, owner.id, "member", "cs-member");
    stage = (await defaultPipeline(org)).stages[0].id;
  });

  it("a new business starts with the three default texts, even without the plan key", async () => {
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.call_scripts where organization_id = $1", [org]))).toBe(3);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.call_scripts where organization_id = $1", [org]))).toBe(0);
  });

  it("needs the plan key to add or change, never to remove", async () => {
    await setKey(org, false);
    expect((await pgError(add(owner.id, "בלי מפתח"))).hint).toBe("feature:call_scripts");
    const seeded = (await asUser(owner.id, (q) => q<{ id: string }>("select id from public.call_scripts where organization_id = $1 order by position limit 1", [org]))).rows[0].id;
    expect((await pgError(asUser(owner.id, (q) => q("update public.call_scripts set title = 'שונה' where id = $1", [seeded])))).hint).toBe("feature:call_scripts");
    // switching off needs no key; switching on again does
    expect((await asUser(owner.id, (q) => q("update public.call_scripts set is_active = false where id = $1", [seeded]))).rowCount).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.call_scripts set is_active = true where id = $1", [seeded])))).hint).toBe("feature:call_scripts");
    expect((await asUser(owner.id, (q) => q("delete from public.call_scripts where id = $1", [seeded]))).rowCount).toBe(1);
    await setKey(org, true);
  });

  it("owners and admins write, members read; a stage of the business; 200 a business", async () => {
    const id = await add(owner.id, "לשלב", stage);
    expect((await pgError(add(member.id, "של חבר"))).code).toBe("42501");
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.call_scripts where id = $1", [id]))).toBe(1);
    expect((await asUser(member.id, (q) => q("update public.call_scripts set title = 'x' where id = $1", [id]))).rowCount).toBe(0);
    expect((await asUser(member.id, (q) => q("delete from public.call_scripts where id = $1", [id]))).rowCount).toBe(0);
    const otherStage = (await defaultPipeline((await asAdmin((q) => q<{ id: string }>("select organization_id as id from public.memberships where user_id = $1", [outsider.id]))).rows[0].id)).stages[0].id;
    expect((await pgError(add(owner.id, "שלב של עסק אחר", otherStage))).code).toBe("23503");
    await asAdmin((q) =>
      q("insert into public.call_scripts (organization_id, title, body) select $1, 'מילוי ' || g, 'x' from generate_series(1, 200 - (select count(*) from public.call_scripts where organization_id = $1)::int) g", [org]),
    );
    expect((await pgError(add(owner.id, "מעל המכסה"))).hint).toBe("call_scripts:max");
  });
});
