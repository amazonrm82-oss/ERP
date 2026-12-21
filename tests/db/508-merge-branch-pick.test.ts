import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string };

/**
 * RVW-154 (א): a lead's branch (BRN-01/02) is a merge pick, judged by a person's rule (app.merge_pick_check): the plan
 * key `branches` and an active branch of the business; an empty pick or the kept lead's own branch passes.
 */
describe("merge: a lead's branch is a pick (RVW-154 א)", () => {
  let owner: U, rep: U;
  let org: string, north: string, south: string, closed: string;
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const merge = (keep: string, dup: string, picks: Record<string, string>) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, 'lead', $2, $3, $4)", [org, keep, dup, JSON.stringify(picks)]));
  const branchOf = (lead: string) =>
    asAdmin(async (q) => (await q<{ b: string | null }>("select branch_id as b from public.leads where id = $1", [lead])).rows[0].b);
  const hintOf = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      return (e as { hint?: string }).hint ?? (e as Error).message;
    }
  };
  const pair = async (keepBranch: string | null, dupBranch: string | null) => {
    const keep = await insertLead(rep.id, org, { full_name: "נשאר", branch_id: keepBranch });
    const dup = await insertLead(rep.id, org, { full_name: "כפול", branch_id: dupBranch });
    return { keep, dup };
  };

  beforeAll(async () => {
    owner = await createUser("mbp-owner");
    org = await createOrg(owner.id, "עסק מיזוג סניפים");
    rep = await addMember(org, owner.id, "member", "mbp-rep");
    await setFeatures({ branches: true });
    await asUser(owner.id, async (q) => {
      north = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'צפון') returning id", [org])).rows[0].id;
      south = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id;
      closed = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'סגור') returning id", [org])).rows[0].id;
    });
  });

  it("app.merge_columns names branch_id for leads only", async () => {
    const cols = await asAdmin(async (q) => {
      const r = await q<{ lead: string[]; contact: string[]; company: string[] }>(
        "select app.merge_columns('lead') as lead, app.merge_columns('contact') as contact, app.merge_columns('company') as company",
      );
      return r.rows[0];
    });
    expect(cols.lead).toContain("branch_id");
    expect(cols.contact).not.toContain("branch_id");
    expect(cols.company).not.toContain("branch_id");
  });

  it("the duplicate's active branch is taken when picked, kept when not", async () => {
    const a = await pair(north, south);
    await merge(a.keep, a.dup, { branch_id: "merge" });
    expect(await branchOf(a.keep)).toBe(south);

    const b = await pair(north, south);
    await merge(b.keep, b.dup, {});
    expect(await branchOf(b.keep)).toBe(north);

    // an empty branch clears the kept lead's, as a person may
    const c = await pair(north, null);
    await merge(c.keep, c.dup, { branch_id: "merge" });
    expect(await branchOf(c.keep)).toBeNull();
  });

  it("an inactive branch is refused, the same one passes", async () => {
    const a = await pair(null, closed);
    const b = await pair(closed, closed);
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [closed]));
    expect(await hintOf(merge(a.keep, a.dup, { branch_id: "merge" }))).toBe("branch:inactive");
    expect(await branchOf(a.keep)).toBeNull();
    await merge(b.keep, b.dup, { branch_id: "merge" });
    expect(await branchOf(b.keep)).toBe(closed);
  });

  it("without the plan key a different branch is refused, an empty one passes", async () => {
    const a = await pair(null, north);
    const b = await pair(north, null);
    await setFeatures({ branches: false });
    try {
      expect(await hintOf(merge(a.keep, a.dup, { branch_id: "merge" }))).toBe("feature:branches");
      await merge(b.keep, b.dup, { branch_id: "merge" });
      expect(await branchOf(b.keep)).toBeNull();
    } finally {
      await setFeatures({ branches: true });
    }
  });

  it("a branch of another business is never picked", async () => {
    const other = await createOrg(owner.id, "עסק אחר של סניפים");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"branches\": true}' where organization_id = $1", [other]));
    const foreign = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'זר') returning id", [other])).rows[0].id,
    );
    const a = await pair(null, null);
    // the composite foreign key keeps a lead from holding another business's branch at all
    await expect(asAdmin((q) => q("update public.leads set branch_id = $2 where id = $1", [a.dup, foreign]))).rejects.toThrow();
  });
});
