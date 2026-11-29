import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };

/** BRN-02: a web form's branch, distribution rules on the lead's branch, and a booking page's branch. */
describe("branches in distribution, forms and booking pages (BRN-02)", () => {
  let owner: U, repA: U, repB: U;
  let org: string, north: string, south: string, token: string, formId: string;
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const setFeaturesOf = (id: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [id, JSON.stringify(features)]));
  const submit = (phone: string) =>
    asService(async (q) => (await q<{ r: { lead_id: string } }>("select public.intake_submit($1, 'webhook', $2) as r", [token, JSON.stringify({ full_name: "פונה", phone })])).rows[0].r.lead_id);
  const leadRow = (id: string) =>
    asAdmin(async (q) => (await q<{ owner_id: string | null; branch_id: string | null }>("select owner_id, branch_id from public.leads where id = $1", [id])).rows[0]);

  beforeAll(async () => {
    owner = await createUser("brr-owner");
    org = await createOrg(owner.id, "עסק סניפים");
    repA = await addMember(org, owner.id, "member", "brr-a");
    repB = await addMember(org, owner.id, "member", "brr-b");
    await setFeatures({ branches: true, lead_distribution: true });
    await asUser(owner.id, async (q) => {
      north = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'צפון') returning id", [org])).rows[0].id;
      south = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id;
      const form = (
        await q<{ id: string; token: string }>(
          "insert into public.forms (organization_id, kind, name, owner_id, assign_mode, branch_id) values ($1, 'webhook', 'טופס צפון', $2, 'owner', $3) returning id, token",
          [org, repA.id, north],
        )
      ).rows[0];
      formId = form.id;
      token = form.token;
    });
  });

  it("a new lead from a web form takes the form's branch", async () => {
    const lead = await submit("0501111111");
    expect((await leadRow(lead)).branch_id).toBe(north);
  });

  it("a person picks only an active branch for a form, with the key", async () => {
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [south]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.forms set branch_id = $2 where id = $1", [formId, south])))).hint).toBe("branch:inactive");
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [south]));
  });

  it("a rule on the lead's branch sends it to its person; a branch-only rule is allowed", async () => {
    await asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3)", [org, north, repB.id]));
    // the form gives the lead to repA, but its rule-driven distribution is only for round robin forms
    await asUser(owner.id, (q) => q("update public.forms set assign_mode = 'round_robin' where id = $1", [formId]));
    const lead = await submit("0502222222");
    expect(await leadRow(lead)).toEqual({ owner_id: repB.id, branch_id: north });
    // the automation round robin judges an existing lead's own branch
    const context = await asAdmin(async (q) => (await q<{ c: Record<string, unknown> }>("select app.lead_routing_context($1, $2) as c", [org, lead])).rows[0].c);
    expect(context.branch_id).toBe(north);
    const matched = await asAdmin(async (q) => (await q<{ user_id: string | null }>("select user_id from app.lead_rule_match($1, $2)", [org, JSON.stringify({ branch_id: south })])).rows[0].user_id);
    expect(matched).toBeNull();
  });

  it("without the key a branch rule matches nothing and no branch is given", async () => {
    await setFeatures({ branches: false, lead_distribution: true });
    const matched = await asAdmin(async (q) => (await q<{ user_id: string | null }>("select user_id from app.lead_rule_match($1, $2)", [org, JSON.stringify({ branch_id: north })])).rows[0].user_id);
    expect(matched).toBeNull();
    const lead = await submit("0503333333");
    expect((await leadRow(lead)).branch_id).toBeNull();
    // a new branch rule needs the key
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, branch_id, team_id) values ($1, $2, (select id from public.teams where organization_id = $1 limit 1))", [org, north])))).code).toBeDefined();
    await setFeatures({ branches: true, lead_distribution: true });
  });

  it("a rule needs a condition; a branch a rule uses is not removed (owner (545) ב)", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.lead_routing_rules (organization_id, user_id) values ($1, $2)", [org, repA.id])))).code).toBe("23514");
    const rule = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3) returning id", [org, south, repA.id])).rows[0].id,
    );
    const refused = (await pgError(asUser(owner.id, (q) => q("delete from public.branches where id = $1", [south])))) as { hint?: string; detail?: string };
    expect(refused.hint).toBe("branch:in_rule");
    expect(refused.detail).toBe(rule);
    // the server's own delete is refused the same way; the rule's removal frees the branch
    expect((await pgError(asAdmin((q) => q("delete from public.branches where id = $1", [south])))).hint).toBe("branch:in_rule");
    await asUser(owner.id, (q) => q("delete from public.lead_routing_rules where id = $1", [rule]));
    expect((await asUser(owner.id, (q) => q("delete from public.branches where id = $1", [south]))).rowCount).toBe(1);
    south = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id);
  });

  it("deleting the business takes its branches and their rules", async () => {
    const other = await createOrg(owner.id, "עסק נמחק");
    await setFeaturesOf(other, { branches: true, lead_distribution: true });
    await asUser(owner.id, async (q) => {
      const b = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'סניף') returning id", [other])).rows[0].id;
      await q("insert into public.lead_routing_rules (organization_id, branch_id, user_id) values ($1, $2, $3)", [other, b, owner.id]);
    });
    await asAdmin((q) => q("delete from public.organizations where id = $1", [other]));
    expect(await asAdmin((q) => count(q, "select 1 from public.branches where organization_id = $1", [other]))).toBe(0);
  });

  it("a booking through a page gives its meeting, and the lead it made, the page's branch", async () => {
    const page = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, branch_id) select $1, $2, 'דף דרום', t.id, $3 from public.meeting_types t where t.organization_id = $1 order by t.position limit 1 returning id",
          [org, repA.id, south],
        )
      ).rows[0].id,
    );
    const { lead, meeting } = await asAdmin(async (q) => {
      const lead = (await q<{ id: string }>("insert into public.leads (organization_id, status_id, full_name, owner_id) select $1, s.id, 'מזמין', $2 from public.lead_statuses s where s.organization_id = $1 and s.is_default returning id", [org, repA.id])).rows[0].id;
      const meeting = (
        await q<{ id: string }>("insert into public.meetings (organization_id, title, starts_at, ends_at, lead_id, owner_id) values ($1, 'פגישה', now() + interval '2 days', now() + interval '2 days 1 hour', $2, $3) returning id", [org, lead, repA.id])
      ).rows[0].id;
      await q("insert into app.booking_manage_links (token_hash, organization_id, meeting_id, page_id) values (repeat('a', 64), $1, $2, $3)", [org, meeting, page]);
      return { lead, meeting };
    });
    const branches = await asAdmin(async (q) =>
      (await q<{ m: string | null; l: string | null }>("select (select branch_id from public.meetings where id = $1) as m, (select branch_id from public.leads where id = $2) as l", [meeting, lead])).rows[0],
    );
    expect(branches).toEqual({ m: south, l: south });
    // a person sets a page's branch only with an active branch
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [north]));
    expect((await pgError(asUser(owner.id, (q) => q("update public.booking_pages set branch_id = $2 where id = $1", [page, north])))).hint).toBe("branch:inactive");
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [north]));
  });
});
