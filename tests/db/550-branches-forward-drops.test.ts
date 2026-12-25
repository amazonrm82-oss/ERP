import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultLeadStatus, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string };

/**
 * Backlog item 17 (migration 021640): (a) EML-04 / RVW-226 the forward drop counters flushed to app.platform_log nightly,
 * (b) RVW-154 א a branch holding more than 500 records is refused on delete, (c) BRN-02 three more reports take p_branch.
 */
describe("forward drop log, bounded branch delete, more branch report filters (021640)", () => {
  let owner: U, rep: U;
  let org: string, north: string, south: string;
  let pipeline: { pipelineId: string; stages: { id: string; kind: string }[] };
  const from = "2000-01-01T00:00:00Z";
  const to = "2100-01-01T00:00:00Z";

  beforeAll(async () => {
    owner = await createUser("bfd-owner");
    org = await createOrg(owner.id, "עסק סניפים וספירות");
    rep = await addMember(org, owner.id, "member", "bfd-rep");
    pipeline = await defaultPipeline(org);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ branches: true })]));
    await asUser(owner.id, async (q) => {
      north = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'צפון') returning id", [org])).rows[0].id;
      south = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'דרום') returning id", [org])).rows[0].id;
    });
  });

  describe("(a) the forward drop counters", () => {
    it("logs one counts-only line per business and finished UTC day, once, and leaves today alone", async () => {
      await asAdmin(async (q) => {
        await q(
          `insert into app.email_reply_forward_days (organization_id, day, no_target, unavailable, failed, capped)
           values ($1, (now() at time zone 'UTC')::date - 2, 2, 1, 0, 3),
                  ($1, (now() at time zone 'UTC')::date, 5, 0, 0, 0)`,
          [org],
        );
        await q("select app.run_email_inbound_nightly()");
      });
      const lines = async () =>
        asAdmin(async (q) =>
          (
            await q<{ d: Record<string, unknown>; actor: string | null }>(
              "select details as d, actor_id as actor from app.platform_log where action = 'email_reply.forward_dropped' and organization_id = $1",
              [org],
            )
          ).rows,
        );
      const first = await lines();
      expect(first).toHaveLength(1);
      expect(first[0].actor).toBeNull();
      expect(first[0].d).toMatchObject({ no_target: 2, unavailable: 1, failed: 0, capped: 3, total: 6 });
      expect(Object.keys(first[0].d).sort()).toEqual(["capped", "day", "failed", "no_target", "total", "unavailable"]);
      const logged = await asAdmin(async (q) =>
        (
          await q<{ today: boolean; logged: boolean }>(
            "select day = (now() at time zone 'UTC')::date as today, logged_at is not null as logged from app.email_reply_forward_days where organization_id = $1 order by day",
            [org],
          )
        ).rows,
      );
      expect(logged).toEqual([
        { today: false, logged: true },
        { today: true, logged: false },
      ]);
      // a second night logs nothing again
      await asAdmin((q) => q("select app.run_email_inbound_nightly()"));
      expect(await lines()).toHaveLength(1);
    });

    it("the new function is a definer with no grants", async () => {
      const rows = await asAdmin(async (q) =>
        (
          await q<{ definer: boolean; auth: boolean; service: boolean }>(
            `select p.prosecdef as definer, has_function_privilege('authenticated', p.oid, 'execute') as auth,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p where p.oid = 'app.flush_email_reply_forward_drops()'::regprocedure`,
          )
        ).rows,
      );
      expect(rows).toEqual([{ definer: true, auth: false, service: false }]);
    });
  });

  describe("(b) removing a branch with many records", () => {
    it("refuses above 500 records (binned ones counted), and removes once it is 500 or fewer", async () => {
      const status = await defaultLeadStatus(org);
      const open = pipeline.stages.find((s) => s.kind === "open")!.id;
      const dealId = await asUser(owner.id, async (q) => {
        await q(
          "insert into public.leads (organization_id, status_id, full_name, branch_id) select $1, $2, 'ליד ' || g, $3 from generate_series(1, 500) g",
          [org, status, south],
        );
        await q("update public.leads set deleted_at = now() where id = (select id from public.leads where organization_id = $1 and branch_id = $2 limit 1)", [org, south]);
        return (
          await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, branch_id) values ($1, 'ד', $2, $3, $4) returning id", [
            org,
            pipeline.pipelineId,
            open,
            south,
          ])
        ).rows[0].id;
      });
      const error = (await pgError(asUser(owner.id, (q) => q("delete from public.branches where id = $1", [south])))) as { code?: string; hint?: string; detail?: string };
      expect(error.code).toBe("P0001");
      expect(error.hint).toBe("branch:many_records");
      expect(error.detail).toBe("501");
      // the branch and its records are untouched
      expect(await asAdmin(async (q) => (await q("select 1 from public.leads where organization_id = $1 and branch_id = $2", [org, south])).rowCount)).toBe(500);
      // switching it off is the way, and it works
      await asUser(owner.id, (q) => q("update public.branches set is_active = false where id = $1", [south]));
      // at 500 records the delete goes through and clears them
      await asUser(owner.id, (q) => q("update public.deals set branch_id = null where id = $1", [dealId]));
      const removed = await asUser(owner.id, async (q) => (await q("delete from public.branches where id = $1 returning id", [south])).rowCount);
      expect(removed).toBe(1);
      expect(await asAdmin(async (q) => (await q("select 1 from public.leads where organization_id = $1 and branch_id = $2", [org, south])).rowCount)).toBe(0);
    });

    it("the business's own deletion is never refused by the bound", async () => {
      const boss = await createUser("bfd-boss");
      const other = await createOrg(boss.id, "עסק שנמחק");
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [other, JSON.stringify({ branches: true })]));
      const status = await defaultLeadStatus(other);
      await asUser(boss.id, async (q) => {
        const branch = (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'מלא') returning id", [other])).rows[0].id;
        await q(
          "insert into public.leads (organization_id, status_id, full_name, branch_id) select $1, $2, 'ליד ' || g, $3 from generate_series(1, 501) g",
          [other, status, branch],
        );
      });
      expect(await asAdmin(async (q) => (await q("delete from public.organizations where id = $1 returning id", [other])).rowCount)).toBe(1);
      expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.branch_delete_records_max() as n")).rows[0].n)).toBe(500);
    });
  });

  describe("(c) three more reports filter by branch", () => {
    it("stay invoker, end with p_branch and keep the old call shapes", async () => {
      const rows = await asAdmin(async (q) =>
        (
          await q<{ name: string; definer: boolean; args: string }>(
            `select p.proname as name, p.prosecdef as definer, pg_get_function_identity_arguments(p.oid) as args
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('report_funnel', 'report_rep_performance', 'report_cycle_length')
              order by p.proname`,
          )
        ).rows,
      );
      expect(rows.map((r) => r.name)).toEqual(["report_cycle_length", "report_funnel", "report_rep_performance"]);
      for (const row of rows) {
        expect(row.definer, row.name).toBe(false);
        expect(row.args.endsWith("p_branch uuid"), row.name).toBe(true);
      }
      const retired = await asAdmin(async (q) =>
        (
          await q<{ name: string; auth: boolean }>(
            `select p.proname as name, has_function_privilege('authenticated', p.oid, 'execute') as auth
               from pg_proc p where p.pronamespace = 'app'::regnamespace and p.proname like 'report_%_021640_retired' order by 1`,
          )
        ).rows,
      );
      expect(retired.map((r) => r.name)).toEqual([
        "report_cycle_length_021640_retired",
        "report_funnel_021640_retired",
        "report_rep_performance_021640_retired",
      ]);
      expect(retired.every((r) => !r.auth)).toBe(true);
    });

    it("count only the chosen branch's leads and deals", async () => {
      const won = pipeline.stages.find((s) => s.kind === "won")!.id;
      const status = await defaultLeadStatus(org);
      const east = await asUser(owner.id, async (q) => (await q<{ id: string }>("insert into public.branches (organization_id, name) values ($1, 'מזרח') returning id", [org])).rows[0].id);
      await asUser(owner.id, async (q) => {
        for (const [branch, amount] of [[north, 1000], [east, 400], [null, 250]] as const) {
          await q("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, branch_id) values ($1, 'ד', $2, $3, $4, $5)", [org, pipeline.pipelineId, won, amount, branch]);
        }
        for (const branch of [north, north, east]) {
          await q("insert into public.leads (organization_id, status_id, full_name, branch_id) values ($1, $2, 'ליד', $3)", [org, status, branch]);
        }
      });
      const run = <T>(sql: string, params: unknown[]) => asUser(owner.id, async (q) => (await q<{ r: T }>(sql, params)).rows[0].r);

      const funnel = (branch: string | null) =>
        run<{ leads: { created: number }; deals: { deals: number; won: number } }>("select public.report_funnel($1, $2, $3, null, $4, $5) as r", [org, from, to, pipeline.pipelineId, branch]);
      expect(Number((await funnel(east)).leads.created)).toBe(1);
      expect(Number((await funnel(north)).deals.won)).toBe(1);
      expect(Number((await funnel(null)).deals.won)).toBeGreaterThanOrEqual(3);

      const reps = async (branch: string | null) =>
        (await run<{ won_amount: number }[]>("select public.report_rep_performance($1, $2, $3, null, $4) as r", [org, from, to, branch])).reduce((s, r) => s + Number(r.won_amount), 0);
      expect(await reps(north)).toBe(1000);
      expect(await reps(east)).toBe(400);
      expect(await reps(null)).toBe(1650);

      const cycle = (branch: string | null) => run<{ won: number }>("select public.report_cycle_length($1, $2, $3, null, null, $4) as r", [org, from, to, branch]);
      expect(Number((await cycle(east)).won)).toBe(1);
      expect(Number((await cycle(null)).won)).toBe(3);

      // the old call shapes still resolve
      await asUser(owner.id, async (q) => {
        await q("select public.report_funnel($1, $2, $3, null, null)", [org, from, to]);
        await q("select public.report_rep_performance($1, $2, $3, null)", [org, from, to]);
        await q("select public.report_cycle_length($1, $2, $3, null, null)", [org, from, to]);
      });
      // a member who sees only their own records counts no more than RLS shows (invoker, as before)
      expect(await asUser(rep.id, async (q) => (await q<{ r: { won_amount: number }[] }>("select public.report_rep_performance($1, $2, $3, null, $4) as r", [org, from, to, north])).rows[0].r.length)).toBeLessThanOrEqual(1);
    });
  });
});
