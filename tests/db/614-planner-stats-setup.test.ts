import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, createOrg, createUser, defaultLeadStatus } from "./helpers";
import { analyzeStaleTables } from "./planner-stats.setup";

afterAll(closePool);

/**
 * BACKLOG wave 4 round, item 9: a file that analyzed a bulk fixture and deleted it leaves statistics that describe rows no
 * longer there; the setup file (planner-stats.setup.ts) analyzes such tables before the next file, and only those.
 */
describe("the database tests' planner statistics setup", () => {
  it("analyzes a table whose estimate still counts a deleted bulk fixture, and leaves an honest one alone", async () => {
    const owner = await createUser("stats-owner");
    const org = await createOrg(owner.id, "עסק סטטיסטיקה");
    const status = await defaultLeadStatus(org);
    const estimate = () =>
      asAdmin(async (q) => Number((await q<{ n: string }>("select reltuples::bigint as n from pg_class where oid = 'public.leads'::regclass")).rows[0].n));
    await asAdmin(async (q) => {
      await q("insert into public.leads (organization_id, status_id, full_name) select $1, $2, 'ליד ' || g from generate_series(1, 2500) g", [org, status]);
      await q("analyze public.leads");
    });
    expect(await estimate()).toBeGreaterThan(2000);
    await asAdmin((q) => q("delete from public.leads where organization_id = $1", [org]));
    // autovacuum may not have run yet: the estimate still says thousands
    const analyzed = await analyzeStaleTables();
    expect(analyzed).toContain("public.leads");
    expect(await estimate()).toBeLessThan(100);
    // nothing stale is left, so a second pass analyzes nothing
    expect(await analyzeStaleTables()).toEqual([]);
  });
});
