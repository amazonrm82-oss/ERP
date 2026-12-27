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

  it("a custom role, a view-only pipeline rule and an edit share decide the tick like the deal's edit (PRM-03, PRM-04, REC-12)", async () => {
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"granular_permissions\": true, \"record_sharing\": true}' where organization_id = $1", [org]),
    );
    const item = await addItem(owner.id, openStage, "פריט להרשאות");
    const pipeline = await defaultPipeline(org);
    const otherDeal = await asUser(other.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של אחר', $2, $3) returning id", [org, pipeline.pipelineId, openStage])).rows[0].id,
    );
    const roleMember = await addMember(org, owner.id, "member", "plb-role");
    const roleDeal = await asUser(roleMember.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה של בעל תפקיד', $2, $3) returning id", [org, pipeline.pipelineId, openStage])).rows[0].id,
    );
    // a custom role whose deal edit scope is none: not even the member's own deal
    const roleId = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, 'בלי עריכת עסקאות', 'member', $2) returning id", [org, JSON.stringify({ deal: { view: "all", edit: "none" } })])).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, roleMember.id, roleId]));
    expect((await pgError(tick(roleMember.id, roleDeal, item))).code).toBe("42501");
    // own scope: the member's own deal yes, another member's no
    await asAdmin((q) => q("update public.custom_roles set scopes = $2 where id = $1", [roleId, JSON.stringify({ deal: { view: "all", edit: "own" } })]));
    expect((await pgError(tick(roleMember.id, otherDeal, item))).code).toBe("42501");
    await tick(roleMember.id, roleDeal, item);

    // a pipeline rule that gives the member view only: their own deal there takes no tick
    const ruleId = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.pipeline_access (organization_id, pipeline_id, level, subject_kind, user_id) values ($1, $2, 'view', 'user', $3) returning id", [org, pipeline.pipelineId, member.id])).rows[0].id,
    );
    const freshDeal = await asAdmin(async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'עסקה בתהליך מוגבל', $2, $3, $4) returning id", [org, pipeline.pipelineId, openStage, member.id])).rows[0].id,
    );
    expect((await pgError(tick(member.id, freshDeal, item))).code).toBe("42501");
    await asAdmin(async (q) => {
      await q("delete from public.pipeline_access where id = $1", [ruleId]);
      await q("update public.pipelines set access_restricted = false where id = $1", [pipeline.pipelineId]);
    });

    // an edit share on a deal the member cannot otherwise edit: ticks and unticks
    expect((await pgError(tick(member.id, otherDeal, item))).code).toBe("42501");
    await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, deal_id, user_id, level) values ($1, $2, $3, 'edit')", [org, otherDeal, member.id]));
    await tick(member.id, otherDeal, item);
    expect((await asUser(member.id, (q) => q("delete from public.deal_stage_checks where deal_id = $1 and item_id = $2", [otherDeal, item]))).rowCount).toBe(1);
    // a view share is not enough
    await asAdmin((q) => q("update public.record_shares set level = 'view' where deal_id = $1 and user_id = $2", [otherDeal, member.id]));
    expect((await pgError(tick(member.id, otherDeal, item))).code).toBe("42501");
  });

  it("switching a required item to optional needs no plan key", async () => {
    const item = await addItem(owner.id, openStage, "פריט חובה");
    await setKey(org, false);
    expect((await asUser(owner.id, (q) => q("update public.stage_checklist_items set is_required = false where id = $1", [item]))).rowCount).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.stage_checklist_items set is_required = true where id = $1", [item])))).hint).toBe("feature:stage_checklists");
    // a change of the label together with the switch still needs the key
    expect((await pgError(asUser(owner.id, (q) => q("update public.stage_checklist_items set label = 'אחר' where id = $1", [item])))).hint).toBe("feature:stage_checklists");
    await setKey(org, true);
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

/**
 * Owner (919) ב (migration stage_checklist_required): a person's move that takes a deal forward out of a stage with an
 * unticked required item is refused by the database too; a move back, to a lost stage, without the key, or by the server
 * is not.
 */
describe("a required checklist item blocks the move forward in the database (PLB-01, (919) ב)", () => {
  it("refuses a person's forward move until the item is ticked; the server, a move back and a lost stage pass", async () => {
    const owner = await createUser("plb919-owner");
    const org = await createOrg(owner.id, "עסק חובה");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"stage_checklists\": true}' where organization_id = $1", [org]),
    );
    const pipeline = await defaultPipeline(org);
    const open = pipeline.stages.filter((s) => s.kind === "open");
    const won = pipeline.stages.find((s) => s.kind === "won")!.id;
    const lost = pipeline.stages.find((s) => s.kind === "lost")!.id;
    const newDeal = (stage: string) =>
      asUser(owner.id, async (q) =>
        (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה', $2, $3) returning id", [org, pipeline.pipelineId, stage])).rows[0].id,
      );
    const move = (deal: string, stage: string) => asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, stage]));
    const stageOf = (deal: string) => asAdmin(async (q) => (await q<{ s: string }>("select stage_id as s from public.deals where id = $1", [deal])).rows[0].s);
    const required = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.stage_checklist_items (organization_id, stage_id, label) values ($1, $2, 'חובה') returning id", [org, open[0].id])).rows[0].id,
    );
    await asUser(owner.id, (q) => q("insert into public.stage_checklist_items (organization_id, stage_id, label, is_required) values ($1, $2, 'רשות', false)", [org, open[0].id]));
    const deal = await newDeal(open[0].id);

    // forward to the next open stage and to won: refused, with the count
    const refused = (await move(deal, open[1].id).then(
      () => null,
      (error: unknown) => error,
    )) as { code?: string; hint?: string; detail?: string } | null;
    expect([refused?.code, refused?.hint, refused?.detail]).toEqual(["P0001", "stage_checklist:required", "1"]);
    expect((await pgError(move(deal, won))).hint).toBe("stage_checklist:required");
    expect(await stageOf(deal)).toBe(open[0].id);
    // to a lost stage: no question
    await move(deal, lost);
    await move(deal, open[0].id);
    // the server (an automation, a definer path) is never refused
    await asAdmin((q) => q("update public.deals set stage_id = $2 where id = $1", [deal, open[1].id]));
    // a move back asks nothing
    await move(deal, open[0].id);
    // without the key the move asks nothing
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"stage_checklists\": false}' where organization_id = $1", [org]));
    await move(deal, open[1].id);
    await move(deal, open[0].id);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"stage_checklists\": true}' where organization_id = $1", [org]));
    // ticked (the optional item never counts): the move goes
    await asUser(owner.id, (q) => q("insert into public.deal_stage_checks (organization_id, deal_id, item_id) values ($1, $2, $3)", [org, deal, required]));
    await move(deal, open[1].id);
    expect(await stageOf(deal)).toBe(open[1].id);
    // a stage with no required item asks nothing
    const plain = await newDeal(open[1].id);
    await move(plain, won);

    // review: the count answers only for a deal the caller reads; another member (visibility 'own') learns nothing
    const other = await newDeal(open[0].id);
    const member = await addMember(org, owner.id, "member", "plb919-member");
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    const missing = (u: { id: string }) =>
      asUser(u.id, async (q) => (await q<{ n: number }>("select app.deal_checklist_missing($1, $2, $3, $4) as n", [org, other, open[0].id, open[1].id])).rows[0].n);
    expect(await missing(owner)).toBe(1);
    expect(await missing(member)).toBe(0);
  });
});
