import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, defaultPipeline, insertLead, pgError } from "./helpers";

afterAll(closePool);

const ADD = "insert into public.branches (organization_id, name) values ($1, $2) returning id";

/** BRN-01: branches (owner (527) ב: plan key `branches`, the business plan only); display only, no rights. */
describe("branches (BRN-01)", () => {
  let owner: { id: string };
  let admin: { id: string };
  let manager: { id: string };
  let member: { id: string };
  let viewer: { id: string };
  let org: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const addBranch = (userId: string, name: string) => asUser(userId, async (q) => (await q<{ id: string }>(ADD, [org, name])).rows[0].id);
  const branchOf = (table: string, id: string) =>
    asAdmin(async (q) => (await q<{ b: string | null }>(`select branch_id as b from public.${table} where id = $1`, [id])).rows[0].b);

  beforeAll(async () => {
    owner = await createUser("brn-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "brn-admin");
    manager = await addMember(org, owner.id, "manager", "brn-manager");
    member = await addMember(org, owner.id, "member", "brn-member");
    viewer = await addMember(org, owner.id, "viewer", "brn-viewer");
    pipeline = await defaultPipeline(org);
    await setFeatures({ branches: true, documents: true });
  });

  it("the plans hold the key of answer (527) ב (business only), and the fallback is off", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'branches')::boolean as on from public.plans")).rows);
    const byKey = new Map(rows.map((row) => [row.key, row.on]));
    expect([byKey.get("personal"), byKey.get("basic"), byKey.get("pro"), byKey.get("business")]).toEqual([false, false, false, true]);
    for (const row of rows) expect(row.on, row.key).not.toBeNull();
    expect(await asAdmin(async (q) => (await q<{ f: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'branches')::boolean as f")).rows[0].f)).toBe(false);
  });

  it("owners and admins write; managers, members and viewers read only", async () => {
    const id = await addBranch(admin.id, "תל אביב");
    await addBranch(owner.id, "חיפה");
    for (const u of [manager, member, viewer]) {
      expect(await asUser(u.id, (q) => count(q, "select 1 from public.branches where organization_id = $1", [org]))).toBe(2);
      expect((await pgError(addBranch(u.id, "x"))).code).toBe("42501");
      expect((await asUser(u.id, (q) => q("update public.branches set name = 'x' where id = $1", [id]))).rowCount).toBe(0);
      expect((await asUser(u.id, (q) => q("delete from public.branches where id = $1", [id]))).rowCount).toBe(0);
    }
    // the name is unique per business, ignoring case
    expect((await pgError(addBranch(owner.id, "תל אביב"))).code).toBe("23505");
    expect((await asUser(admin.id, (q) => q("delete from public.branches where organization_id = $1", [org]))).rowCount).toBe(2);
  });

  it("keeps the shape: one-line name, CAP-09 hours, an active member as the responsible person", async () => {
    expect((await pgError(addBranch(owner.id, "שורה\nשנייה"))).code).toBe("23514");
    const bad = await pgError(asUser(owner.id, (q) => q("insert into public.branches (organization_id, name, working_hours) values ($1, 'x', '{\"sun\": [{\"start\": \"10:00\", \"end\": \"09:00\"}]}')", [org])));
    expect(bad.code).toBe("23514");
    const id = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.branches (organization_id, name, working_hours, contact_user_id) values ($1, 'ירושלים', '{\"sun\": [{\"start\": \"09:00\", \"end\": \"13:00\"}]}', $2) returning id", [org, member.id])).rows[0].id,
    );
    expect(id).toBeTruthy();
    const outsider = await createUser("brn-outsider");
    expect((await pgError(asUser(owner.id, (q) => q("update public.branches set contact_user_id = $2 where id = $1", [id, outsider.id])))).hint).toBe("branch:contact");
    // a suspended member cannot be named
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, viewer.id]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.branches set contact_user_id = $2 where id = $1", [id, viewer.id])))).hint).toBe("branch:contact");
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, viewer.id]));
    await asAdmin((q) => q("delete from public.branches where organization_id = $1", [org]));
  });

  it("caps a business at 50 branches", async () => {
    await asAdmin((q) => q("insert into public.branches (organization_id, name) select $1, 'סניף ' || g from generate_series(1, 50) g", [org]));
    expect((await pgError(addBranch(owner.id, "עוד אחד"))).hint).toBe("branches:max");
    await asAdmin((q) => q("delete from public.branches where organization_id = $1", [org]));
  });

  it("without the key nothing new is set; switching off, clearing and removing still work", async () => {
    const id = await addBranch(owner.id, "באר שבע");
    const lead = await insertLead(member.id, org, { branch_id: id });
    expect(await branchOf("leads", lead)).toBe(id);
    await setFeatures({ branches: false, documents: true });
    expect((await pgError(addBranch(owner.id, "x"))).hint).toBe("feature:branches");
    expect((await pgError(asUser(owner.id, (q) => q("update public.branches set name = 'x' where id = $1", [id])))).hint).toBe("feature:branches");
    expect((await pgError(insertLead(member.id, org, { branch_id: id }))).hint).toBe("feature:branches");
    // an unchanged stored value passes, clearing passes, switching off passes
    expect((await asUser(member.id, (q) => q("update public.leads set full_name = 'שם חדש', branch_id = $2 where id = $1", [lead, id]))).rowCount).toBe(1);
    expect((await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [id]))).rowCount).toBe(1);
    expect((await pgError(asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [id])))).hint).toBe("feature:branches");
    expect((await asUser(member.id, (q) => q("update public.leads set branch_id = null where id = $1", [lead]))).rowCount).toBe(1);
    expect((await asUser(owner.id, (q) => q("delete from public.branches where id = $1", [id]))).rowCount).toBe(1);
    await setFeatures({ branches: true, documents: true });
  });

  it("a person picks only an active branch of the business; removing a branch clears its records", async () => {
    const id = await addBranch(owner.id, "נתניה");
    const off = await addBranch(owner.id, "סגור");
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [off]));
    expect((await pgError(insertLead(member.id, org, { branch_id: off }))).hint).toBe("branch:inactive");
    const other = await createOrg(owner.id, "עסק אחר");
    const foreign = await asAdmin(async (q) => (await q<{ id: string }>(ADD, [other, "זר"])).rows[0].id);
    expect((await pgError(insertLead(member.id, org, { branch_id: foreign }))).code).not.toBeUndefined();
    const lead = await insertLead(member.id, org, { branch_id: id });
    const deal = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, branch_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipeline.pipelineId, pipeline.stages[0].id, id])).rows[0].id,
    );
    const meeting = await asUser(member.id, async (q) =>
      (await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, branch_id) values ($1, 'פגישה', now() + interval '1 day', now() + interval '1 day 1 hour', $2) returning id", [org, id])).rows[0].id,
    );
    const doc = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot, branch_id) values ($1, $2, 'receipt', 'BR-1', 1000, $3) returning id", [org, deal, id])).rows[0].id,
    );
    // a recorded document's branch is set when it is recorded
    expect((await pgError(asUser(owner.id, (q) => q("update public.accounting_documents set branch_id = null where id = $1", [doc])))).code).toBe("42501");
    expect((await asUser(owner.id, (q) => q("delete from public.branches where id = $1", [id]))).rowCount).toBe(1);
    for (const [table, row] of [["leads", lead], ["deals", deal], ["meetings", meeting], ["accounting_documents", doc]] as const) {
      expect(await branchOf(table, row), table).toBeNull();
    }
    await asAdmin((q) => q("delete from public.branches where organization_id = $1", [org]));
  });

  it("a new record without a branch takes its owner's default branch, else the writer's", async () => {
    const north = await addBranch(owner.id, "צפון");
    const south = await addBranch(owner.id, "דרום");
    // a member sets their own default; only owners and admins set someone else's
    await asUser(member.id, (q) => q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [org, member.id, north]));
    expect((await pgError(asUser(member.id, (q) => q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [org, manager.id, north])))).code).toBe("42501");
    await asUser(admin.id, (q) => q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [org, owner.id, south]));
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.member_default_branches where organization_id = $1", [org]))).toBe(2);
    // the member's own lead
    const mine = await insertLead(member.id, org);
    expect(await branchOf("leads", mine)).toBe(north);
    // the owner writes a lead owned by the member: the owner of the row decides
    const theirs = await insertLead(owner.id, org, { owner_id: member.id });
    expect(await branchOf("leads", theirs)).toBe(north);
    // a document has no owner: the writer's default
    const deal = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'ד', $2, $3) returning id", [org, pipeline.pipelineId, pipeline.stages[0].id])).rows[0].id,
    );
    expect(await branchOf("deals", deal)).toBe(south);
    const doc = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.accounting_documents (organization_id, deal_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', 'BR-2', 1000) returning id", [org, deal])).rows[0].id,
    );
    expect(await branchOf("accounting_documents", doc)).toBe(south);
    // an inactive default is not used, nor any default without the key
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [north]));
    expect(await branchOf("leads", await insertLead(member.id, org))).toBeNull();
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [north]));
    await setFeatures({ branches: false, documents: true });
    expect(await branchOf("leads", await insertLead(member.id, org))).toBeNull();
    // the default needs the key to be set or changed, not to be removed
    expect((await pgError(asUser(member.id, (q) => q("update public.member_default_branches set branch_id = $2 where organization_id = $1 and user_id = $3", [org, south, member.id])))).hint).toBe("feature:branches");
    await setFeatures({ branches: true, documents: true });
    expect((await asUser(member.id, (q) => q("update public.member_default_branches set branch_id = $2 where organization_id = $1 and user_id = $3", [org, south, member.id]))).rowCount).toBe(1);
    // a member never changes a colleague's default (the update policy, not only the select one)
    expect((await asUser(member.id, (q) => q("update public.member_default_branches set branch_id = $2 where organization_id = $1 and user_id = $3", [org, north, owner.id]))).rowCount).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ b: string }>("select branch_id as b from public.member_default_branches where organization_id = $1 and user_id = $2", [org, owner.id])).rows[0].b)).toBe(south);
    expect((await asUser(member.id, (q) => q("delete from public.member_default_branches where organization_id = $1 and user_id = $2", [org, member.id]))).rowCount).toBe(1);
  });

  it("an outsider writing into the business gets RLS's plain refusal, never a hint about its plan or branches", async () => {
    await asAdmin((q) => q("delete from public.member_default_branches where organization_id = $1", [org]));
    const north = await addBranch(owner.id, "מערב");
    await asUser(owner.id, (q) => q("insert into public.member_default_branches (organization_id, user_id, branch_id) values ($1, $2, $3)", [org, owner.id, north]));
    const outsider = await createUser("brn-outsider");
    await createOrg(outsider.id);
    for (const branches of [true, false]) {
      await setFeatures({ branches, documents: true });
      const withBranch = await pgError(asUser(outsider.id, (q) => q("insert into public.leads (organization_id, full_name, branch_id) values ($1, 'x', $2)", [org, north])));
      expect([withBranch.code, withBranch.hint ?? null]).toEqual(["42501", null]);
      const withOwner = await pgError(asUser(outsider.id, (q) => q("insert into public.leads (organization_id, full_name, owner_id) values ($1, 'x', $2)", [org, owner.id])));
      expect([withOwner.code, withOwner.hint ?? null]).toEqual(["42501", null]);
    }
    await setFeatures({ branches: true, documents: true });
    await asAdmin((q) => q("delete from public.member_default_branches where organization_id = $1", [org]));
    await asAdmin((q) => q("delete from public.branches where id = $1", [north]));
  });

  it("conversion gives the new deal the lead's branch", async () => {
    const east = await addBranch(owner.id, "מזרח");
    const lead = await insertLead(member.id, org, { branch_id: east, owner_id: member.id });
    const result = await asUser(member.id, async (q) =>
      (await q<{ r: { deal_id: string } }>("select public.convert_lead($1, true, null, 250000) as r", [lead])).rows[0].r,
    );
    expect(await branchOf("deals", result.deal_id)).toBe(east);
  });

  it("the card layout knows the branch of leads and deals", async () => {
    const keys = await asAdmin(async (q) => (await q<{ l: string[]; d: string[] }>("select app.card_layout_builtin_keys('lead') as l, app.card_layout_builtin_keys('deal') as d")).rows[0]);
    expect(keys.l).toContain("branch_id");
    expect(keys.d).toContain("branch_id");
  });
});
