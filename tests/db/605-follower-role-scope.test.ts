import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * PRM-03 follow-up (backlog "סבב השלמות של גל 4", item 4; _follower_role_scope.sql): a conversion copies a lead's
 * followers to the new contact and deal, and a merge moves a duplicate's followers to the kept record, only while the
 * follower's custom role (and, for a deal, the sales process rule) lets them see that record. Before, only the built-in
 * read rule was asked, so a follower could end up following a record their role hides.
 */
describe("followers copied or moved respect custom roles and pipeline rules (PRM-03 follow-up)", () => {
  let owner: U, admin: U, m1: U, m2: U, m3: U;
  let org: string;

  async function makeRole(name: string, scopes: unknown): Promise<string> {
    return asUser(owner.id, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes) values ($1, $2, 'member', $3) returning id",
        [org, `${name} ${Math.random().toString(36).slice(2, 8)}`, JSON.stringify(scopes)],
      )).rows[0].id);
  }
  const assign = (user: U, role: string | null) => asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, user.id, role]));
  const follow = (u: U, col: "lead_id" | "contact_id", id: string) =>
    asUser(u.id, (q) => q(`insert into public.record_followers (organization_id, ${col}) values ($1, $2)`, [org, id]));
  const followersOf = (col: "lead_id" | "contact_id" | "deal_id", id: string) =>
    asAdmin(async (q) =>
      (await q<{ user_id: string }>(`select user_id::text from public.record_followers where ${col} = $1`, [id])).rows.map((r) => r.user_id).sort(),
    );
  const convert = (u: U, lead: string) =>
    asUser(u.id, async (q) => (await q<{ r: { contact_id: string; deal_id: string } }>("select public.convert_lead($1, true, null, 0) as r", [lead])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("frs-owner");
    org = await createOrg(owner.id, "עסק עוקבים");
    admin = await addMember(org, owner.id, "admin", "frs-admin");
    m1 = await addMember(org, owner.id, "member", "frs-m1");
    m2 = await addMember(org, owner.id, "member", "frs-m2");
    m3 = await addMember(org, owner.id, "member", "frs-m3");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"custom_roles\": true, \"granular_permissions\": true}' where organization_id = $1", [org]),
    );
  });

  it("a conversion copies a follower to the contact and deal only while their custom role's view scope covers them", async () => {
    const lead = await insertLead(owner.id, org, { full_name: "ליד להמרה", owner_id: owner.id });
    for (const u of [admin, m1, m2]) await follow(u, "lead_id", lead);
    const ownOnly = await makeRole("רק שלו", { contact: { view: "own" }, deal: { view: "own" } });
    await assign(m1, ownOnly);
    const r = await convert(owner, lead);
    // m1 still follows the lead it may see, but not the contact and deal its role hides
    expect(await followersOf("lead_id", lead)).toEqual([admin.id, m1.id, m2.id].sort());
    expect(await followersOf("contact_id", r.contact_id)).toEqual([admin.id, m2.id].sort());
    expect(await followersOf("deal_id", r.deal_id)).toEqual([admin.id, m2.id].sort());
    // a role that covers the deal but not the contact copies to the deal only
    const dealOnly = await makeRole("עסקאות בלבד", { contact: { view: "none" } });
    await assign(m1, dealOnly);
    const lead2 = await insertLead(owner.id, org, { full_name: "ליד שני", owner_id: owner.id });
    await follow(m1, "lead_id", lead2);
    const r2 = await convert(owner, lead2);
    expect(await followersOf("contact_id", r2.contact_id)).toEqual([]);
    expect(await followersOf("deal_id", r2.deal_id)).toEqual([m1.id]);
    await assign(m1, null);
  });

  it("a conversion does not copy a follower to a deal whose sales process rule hides it from them", async () => {
    const pipe = await defaultPipeline(org);
    const lead = await insertLead(owner.id, org, { full_name: "ליד בתהליך סגור", owner_id: owner.id });
    await follow(m2, "lead_id", lead);
    await follow(m3, "lead_id", lead);
    await follow(admin, "lead_id", lead);
    await asUser(owner.id, (q) =>
      q("insert into public.pipeline_access (organization_id, pipeline_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'view')", [org, pipe.pipelineId, m2.id]),
    );
    const r = await convert(owner, lead);
    // m3 has no rule on the restricted process: the contact yes, the deal no; admins are never narrowed
    expect(await followersOf("contact_id", r.contact_id)).toEqual([admin.id, m2.id, m3.id].sort());
    expect(await followersOf("deal_id", r.deal_id)).toEqual([admin.id, m2.id].sort());
  });

  it("a merge moves a duplicate's follower only while their custom role's view scope covers the kept record", async () => {
    const keep = await insertLead(owner.id, org, { full_name: "ליד שנשאר", owner_id: owner.id });
    const dup = await insertLead(owner.id, org, { full_name: "ליד כפול", owner_id: m1.id });
    await follow(m1, "lead_id", dup);
    await follow(m2, "lead_id", dup);
    const ownLeads = await makeRole("לידים שלו", { lead: { view: "own" } });
    await assign(m1, ownLeads);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await followersOf("lead_id", keep)).toEqual([m2.id]);
    // without the role the same follower moves (the built-in rule alone)
    await assign(m1, null);
    const dup2 = await insertLead(owner.id, org, { full_name: "ליד כפול שני", owner_id: m1.id });
    await follow(m1, "lead_id", dup2);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, '{}'::jsonb)", [org, keep, dup2]));
    expect(await followersOf("lead_id", keep)).toEqual([m1.id, m2.id].sort());
  });

  it("a contact merge narrows the same way", async () => {
    const mk = (name: string, ownerId: string) =>
      asAdmin(async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, $2, $3) returning id", [org, name, ownerId])).rows[0].id);
    const keep = await mk("נשאר", owner.id);
    const dup = await mk("כפול", m3.id);
    await follow(m3, "contact_id", dup);
    await follow(m2, "contact_id", dup);
    const ownContacts = await makeRole("אנשי קשר שלו", { contact: { view: "own" } });
    await assign(m3, ownContacts);
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, dup]));
    expect(await followersOf("contact_id", keep)).toEqual([m2.id]);
    await assign(m3, null);
  });
});
