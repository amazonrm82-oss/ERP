import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string };

/** The owner's answers of 29 November 2026 on branches: (544) א report filters, (546) א the booking page's branch. */
describe("branch answers (BRN-01, BRN-02)", () => {
  let owner: U, rep: U;
  let org: string, north: string, south: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const from = "2000-01-01T00:00:00Z";
  const to = "2100-01-01T00:00:00Z";
  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));

  beforeAll(async () => {
    owner = await createUser("bra-owner");
    org = await createOrg(owner.id, "עסק תשובות סניפים");
    rep = await addMember(org, owner.id, "member", "bra-rep");
    pipeline = await defaultPipeline(org);
    await setFeatures({ branches: true, booking_page: true });
    await asUser(owner.id, async (q) => {
      north = (await q<{ id: string }>("insert into public.branches (organization_id, name, address, working_hours) values ($1, 'צפון', 'הרצל 1, חיפה', '{\"sun\": [{\"start\": \"09:00\", \"end\": \"13:00\"}]}') returning id", [org])).rows[0].id;
      south = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id;
    });
  });

  it("the four reports stay invoker and take one new last argument", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; definer: boolean; args: string }>(
          `select p.proname as name, p.prosecdef as definer, pg_get_function_identity_arguments(p.oid) as args
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('report_revenue', 'report_leads_by_source', 'report_response_time', 'report_response_breakdown')
            order by p.proname`,
        )
      ).rows,
    );
    expect(rows.map((r) => r.name)).toEqual(["report_leads_by_source", "report_response_breakdown", "report_response_time", "report_revenue"]);
    for (const row of rows) {
      expect(row.definer, row.name).toBe(false);
      expect(row.args.endsWith("p_branch uuid"), row.name).toBe(true);
    }
  });

  it("revenue, leads by source and response time filter by branch", async () => {
    const won = pipeline.stages.find((s) => s.kind === "won")!.id;
    await asUser(owner.id, async (q) => {
      for (const [branch, amount] of [[north, 1000], [south, 500], [null, 250]] as const) {
        await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, branch_id) values ($1, 'ד', $2, $3, $4, $5)", [org, pipeline.pipelineId, won, amount, branch]);
      }
    });
    await insertLead(rep.id, org, { branch_id: north });
    await insertLead(rep.id, org, { branch_id: north });
    await insertLead(rep.id, org, { branch_id: south });
    const total = async (branch: string | null) =>
      asUser(owner.id, async (q) => {
        const r = (await q<{ r: { by_month: { amount: number }[] } }>("select public.report_revenue($1, $2, $3, null, null, $4) as r", [org, from, to, branch])).rows[0].r;
        return r.by_month.reduce((s, m) => s + Number(m.amount), 0);
      });
    expect(await total(null)).toBe(1750);
    expect(await total(north)).toBe(1000);
    expect(await total(south)).toBe(500);
    // the old call shape (five arguments) still works
    expect(await asUser(owner.id, async (q) => (await q("select public.report_revenue($1, $2, $3, null, null) as r", [org, from, to])).rowCount)).toBe(1);
    const leads = async (fn: string, branch: string | null) =>
      asUser(owner.id, async (q) => {
        const r = (await q<{ r: { leads: number }[] }>(`select public.${fn}($1, $2, $3, null, $4) as r`, [org, from, to, branch])).rows[0].r;
        return r.reduce((s, row) => s + Number(row.leads), 0);
      });
    expect(await leads("report_leads_by_source", null)).toBe(3);
    expect(await leads("report_leads_by_source", north)).toBe(2);
    expect(await leads("report_response_time", south)).toBe(1);
    const breakdown = await asUser(owner.id, async (q) =>
      (await q<{ r: { by_source: { leads: number }[] } }>("select public.report_response_breakdown($1, $2, $3, null, $4) as r", [org, from, to, north])).rows[0].r,
    );
    expect(breakdown.by_source.reduce((s, row) => s + Number(row.leads), 0)).toBe(2);
    // a member who sees only their own leads still counts only those (RLS decides, as before)
    expect(await asUser(rep.id, async (q) => (await q<{ r: { leads: number }[] }>("select public.report_leads_by_source($1, $2, $3, null, $4) as r", [org, from, to, north])).rows[0].r.reduce((s, row) => s + Number(row.leads), 0))).toBeLessThanOrEqual(2);
  });

  it("the public booking page shows the page's active branch, only with the key (owner (546) א)", async () => {
    const token = await asAdmin(async (q) => {
      await q("update public.profiles set working_hours = '{\"sun\": [{\"start\": \"08:00\", \"end\": \"20:00\"}], \"mon\": [{\"start\": \"08:00\", \"end\": \"20:00\"}], \"tue\": [{\"start\": \"08:00\", \"end\": \"20:00\"}], \"wed\": [{\"start\": \"08:00\", \"end\": \"20:00\"}], \"thu\": [{\"start\": \"08:00\", \"end\": \"20:00\"}]}' where id = $1", [rep.id]);
      return (
        await q<{ token: string }>(
          "insert into public.booking_pages (organization_id, user_id, title, meeting_type_id, branch_id) select $1, $2, 'קביעה', t.id, $3 from public.meeting_types t where t.organization_id = $1 order by t.position limit 1 returning token",
          [org, rep.id, north],
        )
      ).rows[0].token;
    });
    const page = () => asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.booking_page_public($1, null, null) as r", [token])).rows[0].r);
    expect((await page()).branch).toEqual({ name: "צפון", address: "הרצל 1, חיפה", working_hours: { sun: [{ start: "09:00", end: "13:00" }] } });
    await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [north]));
    expect((await page()).branch).toBeNull();
    await asUser(owner.id, (q) => q("update public.branches set is_active = true where id = $1", [north]));
    await setFeatures({ branches: false, booking_page: true });
    expect((await page()).branch).toBeNull();
    await setFeatures({ branches: true, booking_page: true });
  });
});
