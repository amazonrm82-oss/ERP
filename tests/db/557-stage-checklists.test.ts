import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

/**
 * PLB-01 (migration stage_checklists): the checklist items of an open stage (owners and admins write, with the plan key
 * `stage_checklists`, 20 a stage) and a deal's ticks (whoever may edit the deal, an item of its current stage).
 */
describe("stage checklists (PLB-01)", () => {
  let owner: { id: string };
  let member: { id: string };
  let other: { id: string };
  let viewer: { id: string };
  let outsider: { id: string };
  let org: string;
  let outsiderOrg: string;
  let openStage: string;
  let nextStage: string;
  let wonStage: string;
  let memberDeal: string;
  let ownerDeal: string;

  const setKey = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('stage_checklists', $2::boolean) where organization_id = $1", [o, on]),
    );
  const addItem = (userId: string, stage: string, label: string) =>
    asUser(userId, async (q) => (await q<{ id: string }>("insert into public.stage_checklist_items (organization_id, stage_id, label) values ($1, $2, $3) returning id", [org, stage, label])).rows[0].id);
  const tick = (userId: string, deal: string, item: string) =>
    asUser(userId, (q) => q("insert into public.deal_stage_checks (organization_id, deal_id, item_id) values ($1, $2, $3)", [org, deal, item]));

  beforeAll(async () => {
    owner = await createUser("plb-owner");
    outsider = await createUser("plb-outsider");
    org = await createOrg(owner.id, "עסק עם רשימות");
    outsiderOrg = await createOrg(outsider.id, "עסק אחר");
    member = await addMember(org, owner.id, "member", "plb-member");
    other = await addMember(org, owner.id, "member", "plb-other");
    viewer = await addMember(org, owner.id, "viewer", "plb-viewer");
    const pipeline = await defaultPipeline(org);
    const open = pipeline.stages.filter((s) => s.kind === "open");
    openStage = open[0].id;
    nextStage = open[1].id;
    wonStage = pipeline.stages.find((s) => s.kind === "won")!.id;
    memberDeal = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של חבר', $2, $3) returning id", [org, pipeline.pipelineId, openStage])).rows[0].id,
    );
    ownerDeal = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של בעלים', $2, $3) returning id", [org, pipeline.pipelineId, openStage])).rows[0].id,
    );
  });

  it("needs the plan key to add an item, never to remove one", async () => {
    await setKey(org, false);
    expect((await pgError(addItem(owner.id, openStage, "בלי מפתח"))).hint).toBe("feature:stage_checklists");
    await setKey(org, true);
    const id = await addItem(owner.id, openStage, "נשלחה הצעת מחיר");
    await setKey(org, false);
    expect((await pgError(asUser(owner.id, (q) => q("update public.stage_checklist_items set label = 'שונה' where id = $1", [id])))).hint).toBe("feature:stage_checklists");
    expect((await asUser(owner.id, (q) => q("delete from public.stage_checklist_items where id = $1", [id]))).rowCount).toBe(1);
    await setKey(org, true);
  });

  it("owners and admins write items, members read them; only an open stage, 20 a stage", async () => {
    const id = await addItem(owner.id, openStage, "שיחת היכרות");
    expect((await pgError(addItem(member.id, openStage, "של חבר"))).code).toBe("42501");
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.stage_checklist_items where id = $1", [id]))).toBe(1);
    expect((await asUser(member.id, (q) => q("update public.stage_checklist_items set label = 'x' where id = $1", [id]))).rowCount).toBe(0);
    expect((await asUser(member.id, (q) => q("delete from public.stage_checklist_items where id = $1", [id]))).rowCount).toBe(0);
    expect((await pgError(addItem(owner.id, wonStage, "בשלב זכייה"))).hint).toBe("stage_checklist:stage_kind");
    for (let i = 0; i < 19; i += 1) await addItem(owner.id, nextStage, `פריט ${i}`);
    await addItem(owner.id, nextStage, "העשרים");
    expect((await pgError(addItem(owner.id, nextStage, "העשרים ואחד"))).hint).toBe("stage_checklist:max");
    // another business sees nothing and writes nothing
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.stage_checklist_items where organization_id = $1", [org]))).toBe(0);
  });

  it("whoever may edit the deal ticks an item of its current stage; the server keeps who and when", async () => {
    const item = await addItem(owner.id, openStage, "אושר תקציב");
    const later = (await asUser(owner.id, (q) => q<{ id: string }>("select id from public.stage_checklist_items where stage_id = $1 limit 1", [nextStage]))).rows[0].id;
    // who ticked is never the client's to write
    expect((await pgError(asUser(member.id, (q) => q("insert into public.deal_stage_checks (organization_id, deal_id, item_id, checked_by) values ($1, $2, $3, $4)", [org, memberDeal, item, owner.id])))).code).toBe("42501");
    expect((await pgError(tick(member.id, memberDeal, later))).code).toBe("42501");
    await tick(member.id, memberDeal, item);
    const row = await asAdmin(async (q) => (await q<{ checked_by: string }>("select checked_by from public.deal_stage_checks where deal_id = $1 and item_id = $2", [memberDeal, item])).rows[0]);
    expect(row.checked_by).toBe(member.id);
    // a deal the member does not own (org visibility: read, not edit), a viewer, an outsider
    expect((await pgError(tick(member.id, ownerDeal, item))).code).toBe("42501");
    expect((await pgError(tick(viewer.id, memberDeal, item))).code).toMatch(/42501|23505/);
    expect((await pgError(tick(outsider.id, memberDeal, item))).code).toMatch(/42501|23505/);
    // every member reading the deal sees the tick; another member cannot remove it, the editor can
    expect(await asUser(other.id, (q) => count(q, "select 1 from public.deal_stage_checks where deal_id = $1", [memberDeal]))).toBe(1);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.deal_stage_checks where organization_id = $1", [org]))).toBe(0);
    expect((await asUser(other.id, (q) => q("delete from public.deal_stage_checks where deal_id = $1", [memberDeal]))).rowCount).toBe(0);
    expect((await asUser(member.id, (q) => q("delete from public.deal_stage_checks where deal_id = $1", [memberDeal]))).rowCount).toBe(1);
    // without the key nothing is ticked
    await setKey(org, false);
    expect((await pgError(tick(member.id, memberDeal, item))).hint).toBe("feature:stage_checklists");
    await setKey(org, true);
    // a tick goes with its item and with its deal
    await tick(owner.id, ownerDeal, item);
    await asUser(owner.id, (q) => q("delete from public.stage_checklist_items where id = $1", [item]));
    expect(await asAdmin((q) => count(q, "select 1 from public.deal_stage_checks where item_id = $1", [item]))).toBe(0);
  });

  it("a deal in the bin takes no tick", async () => {
    const item = await addItem(owner.id, openStage, "פריט לסל");
    await asUser(member.id, (q) => q("update public.deals set deleted_at = now() where id = $1", [memberDeal])).catch(() => null);
    const binned = await asAdmin(async (q) => (await q<{ d: string | null }>("select deleted_at as d from public.deals where id = $1", [memberDeal])).rows[0].d);
    if (binned === null) await asAdmin((q) => q("update public.deals set deleted_at = now() where id = $1", [memberDeal]));
    expect((await pgError(tick(owner.id, memberDeal, item))).code).toBe("42501");
    void outsiderOrg;
  });
});
