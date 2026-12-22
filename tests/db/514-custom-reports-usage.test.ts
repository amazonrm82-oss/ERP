import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser } from "./helpers";

afterAll(closePool);

type Usage = { usage: Array<{ key: string; limit: number | null; used: number }> };

/**
 * RPT-04 follow-up (weekly review RVW-154 ג, migration custom_reports_usage): public.org_plan_usage lists the custom-reports
 * quota while the plan has `custom_reports`, counting every report of the business (what app.custom_reports_quota counts),
 * never another business's; without the flag there is no row.
 */
describe("custom reports on the plan page (RPT-04)", () => {
  let owner: { id: string };
  let member: { id: string };
  let otherOwner: { id: string };
  let org: string;
  let other: string;

  const row = (userId: string, o: string) =>
    asUser(userId, async (q) =>
      (await q<{ u: Usage }>("select public.org_plan_usage($1) as u", [o])).rows[0].u.usage.find((r) => r.key === "max_custom_reports"),
    );
  const addReport = (userId: string, o: string, name: string) =>
    asUser(userId, (q) => q(`insert into public.custom_reports (organization_id, name, spec) values ($1, $2, '{"object": "deal"}')`, [o, name]));
  const setPlan = (o: string, plan: string, features: object) =>
    asAdmin((q) =>
      q("update public.subscriptions set plan_key = $2, status = 'active', feature_overrides = $3::jsonb, limit_overrides = '{}' where organization_id = $1", [
        o,
        plan,
        JSON.stringify(features),
      ]),
    );

  beforeAll(async () => {
    owner = await createUser("cru-owner");
    otherOwner = await createUser("cru-other");
    org = await createOrg(owner.id, "עסק עם דוחות");
    other = await createOrg(otherOwner.id, "עסק אחר");
    member = await addMember(org, owner.id, "member");
    await setPlan(org, "pro", {});
    await setPlan(other, "pro", {});
  });

  it("lists the reports against the plan's quota, the whole business, never another business's", async () => {
    expect(await row(owner.id, org)).toEqual({ key: "max_custom_reports", limit: 50, used: 0 });
    await addReport(owner.id, org, "דוח 1");
    await addReport(owner.id, org, "דוח 2");
    await addReport(otherOwner.id, other, "דוח של עסק אחר");
    expect(await row(owner.id, org)).toEqual({ key: "max_custom_reports", limit: 50, used: 2 });
    // a member who reads none of the (unshared) reports sees the same number, as for every other row
    expect(await row(member.id, org)).toEqual({ key: "max_custom_reports", limit: 50, used: 2 });
    expect(await row(otherOwner.id, other)).toEqual({ key: "max_custom_reports", limit: 50, used: 1 });
  });

  it("matches what the quota trigger counts", async () => {
    await asAdmin((q) => q(`update public.subscriptions set limit_overrides = '{"max_custom_reports": 2}' where organization_id = $1`, [org]));
    expect(await row(owner.id, org)).toEqual({ key: "max_custom_reports", limit: 2, used: 2 });
    const error = await addReport(owner.id, org, "דוח 3").then(
      () => null,
      (e: { hint?: string }) => e,
    );
    expect(error?.hint).toBe("limit:max_custom_reports");
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = '{}' where organization_id = $1", [org]));
  });

  it("shows no cap as such (the business plan) and no row without the flag", async () => {
    await setPlan(org, "business", {});
    expect(await row(owner.id, org)).toEqual({ key: "max_custom_reports", limit: null, used: 2 });
    await setPlan(org, "pro", { custom_reports: false });
    expect(await row(owner.id, org)).toBeUndefined();
    await setPlan(org, "personal", {});
    expect(await row(owner.id, org)).toBeUndefined();
  });
});
