import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asUser, closePool, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

/**
 * RVW-154 (ב): ended automation waits (app.automation_waits, AUT-11) are removed 13 months after they ended, by the pasted
 * app.automation_waits_purge_rows through app.run_automation_waits_purge, run from app.run_old_rows_purge (crm-old-rows-purge).
 * An open wait, a recent ended one and one whose run still reads 'waiting' are kept; the AI step row a removed wait named stays
 * until its own purge (021551), which may take it once no wait names it.
 */
describe("ended automation waits are removed after 13 months (RVW-154 ב)", () => {
  let owner: U;
  let org: string;
  let other: string;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

  // a rule, a lead, a run (with the given status) and one wait on it; ended = how long ago it ended (null = open)
  const wait = async (business: string, ended: string | null, runStatus = "success", aiStep = false) => {
    const lead = await insertLead(owner.id, business, { full_name: `ליד ${randomUUID().slice(0, 6)}` });
    const auto = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active) values ($1, $2, 'lead', 'created', '{}', $3, false) returning id",
          [business, `המתנה ${randomUUID().slice(0, 6)}`, JSON.stringify([{ type: "wait", amount: 10, unit: "minutes" }, { type: "set_field", field: "source_id", value: null }])],
        )
      ).id,
    );
    return asAdmin(async (q) => {
      const key = randomUUID().replace(/-/g, "");
      const run = (
        await one<{ id: string }>(
          q,
          `insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, steps)
           values ($1, $2, 'lead', $3, $4, $5, '[]') returning id`,
          [business, auto, lead, `w:${key}`, runStatus],
        )
      ).id;
      if (aiStep) {
        await q(
          `insert into app.ai_step_jobs (organization_id, run_id, step_key, automation_id, entity_type, record_id, state, finished_at, created_at)
           values ($1, $2, $3, $4, 'lead', $5, 'done', now() - interval '14 months', now() - interval '14 months')`,
          [business, run, key, auto, lead],
        );
      }
      const id = (
        await one<{ id: string }>(
          q,
          `insert into app.automation_waits (organization_id, run_id, automation_id, entity_type, entity_id, kind, resume_at, actions, next_pc, trigger_type, ai_step_key, ended_at, end_reason)
           values ($1, $2, $3, 'lead', $4, 'time', now() + interval '1 hour', '[]'::jsonb, 1, 'manual', $5,
                   case when $6::interval is null then null else now() - $6::interval end,
                   case when $6::interval is null then null else 'resumed' end) returning id`,
          [business, run, auto, lead, aiStep ? key : null, ended],
        )
      ).id;
      return { id, run, key };
    });
  };
  const left = (ids: string[]) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from app.automation_waits where id = any ($1::uuid[])", [ids])).rows.map((r) => r.id).sort());

  beforeAll(async () => {
    owner = await createUser("awp-owner");
    org = await createOrg(owner.id, "עסק ניקוי המתנות");
    other = await createOrg(owner.id, "עסק ניקוי המתנות 2");
  });

  it("the runner is a no-op without the pasted function", async () => {
    const old = await wait(org, "14 months");
    const n = await asAdmin(async (q) => {
      await q("alter function app.automation_waits_purge_rows(integer) rename to automation_waits_purge_rows_hidden");
      try {
        return (await one<{ n: number }>(q, "select app.run_automation_waits_purge() as n")).n;
      } finally {
        await q("alter function app.automation_waits_purge_rows_hidden(integer) rename to automation_waits_purge_rows");
      }
    });
    expect(n).toBe(0);
    expect(await left([old.id])).toEqual([old.id]);
    await asAdmin((q) => q("select app.run_automation_waits_purge()"));
    expect(await left([old.id])).toEqual([]);
  });

  it("removes only ended waits past 13 months, in any business, never an open, recent or still-waiting one", async () => {
    const old = await wait(org, "14 months");
    const oldOther = await wait(other, "13 months 2 days", "stopped");
    const recent = await wait(org, "12 months");
    const recentOther = await wait(other, "1 day");
    const open = await wait(org, null, "waiting");
    const stillWaiting = await wait(org, "14 months", "waiting");
    const all = [old, oldOther, recent, recentOther, open, stillWaiting].map((w) => w.id);
    // through the nightly wrapper, as the cron runs it
    await asAdmin((q) => q("select app.run_old_rows_purge()"));
    expect(await left(all)).toEqual([recent.id, recentOther.id, open.id, stillWaiting.id].sort());
    // the runs stay (only the wait rows go)
    const runs = await asAdmin(async (q) =>
      (await one<{ n: number }>(q, "select count(*)::int as n from public.automation_runs where id = any ($1::uuid[])", [[old.run, oldOther.run]])).n,
    );
    expect(runs).toBe(2);
  });

  it("a removed wait leaves its AI step row, which the step purge may then take", async () => {
    const w = await wait(org, "14 months", "success", true);
    const stepRow = () =>
      asAdmin(async (q) => (await one<{ n: number }>(q, "select count(*)::int as n from app.ai_step_jobs where run_id = $1 and step_key = $2", [w.run, w.key])).n);
    // while the wait names it, the step purge spares it
    await asAdmin((q) => q("select app.run_ai_step_jobs_purge()"));
    expect(await stepRow()).toBe(1);
    await asAdmin((q) => q("select app.run_automation_waits_purge()"));
    expect(await left([w.id])).toEqual([]);
    expect(await stepRow()).toBe(1);
    await asAdmin((q) => q("select app.run_ai_step_jobs_purge()"));
    expect(await stepRow()).toBe(0);
  });

  it("the functions are executable by no client role, the service key included, and the index exists", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ proname: string; granted: boolean }>(
          `select p.proname, (has_function_privilege('service_role', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')
                   or has_function_privilege('anon', p.oid, 'execute')) as granted
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'app' and p.proname in ('run_automation_waits_purge', 'automation_waits_purge_rows', 'run_old_rows_purge')
            order by p.proname`,
        )
      ).rows,
    );
    expect(rows).toEqual([
      { proname: "automation_waits_purge_rows", granted: false },
      { proname: "run_automation_waits_purge", granted: false },
      { proname: "run_old_rows_purge", granted: false },
    ]);
    const idx = await asAdmin(async (q) =>
      (await one<{ n: number }>(q, "select count(*)::int as n from pg_indexes where schemaname = 'app' and indexname = 'automation_waits_ended_idx'")).n,
    );
    expect(idx).toBe(1);
  });
});
