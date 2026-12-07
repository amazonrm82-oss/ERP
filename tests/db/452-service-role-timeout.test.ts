import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, closePool, pgError } from "./helpers";

afterAll(closePool);

/**
 * ANS-645 (owner (645) ב, migration _service_role_statement_timeout.sql): the server role stops a statement after 8
 * seconds; the long batch functions of the OPS-04 worker carry their own exception, which PostgREST lifts to the
 * transaction before the call (a function's own SET clause does not lengthen the statement already running).
 */
const EXCEPTIONS = {
  "public.computed_number_run": "60s",
  "public.computed_refresh_run": "60s",
  "public.digest_job_compose": "60s",
  "public.invoice_documents_record": "60s",
};

describe("ANS-645: the server role's statement timeout", () => {
  it("service_role carries statement_timeout = 8s", async () => {
    const settings = await asAdmin(async (q) =>
      (
        await q<{ s: string[] }>(
          "select coalesce(s.setconfig, '{}') as s from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'service_role' and s.setdatabase = 0",
        )
      ).rows.flatMap((row) => row.s),
    );
    expect(settings).toContain("statement_timeout=8s");
  });

  it("only the four batch functions carry an exception, each its own statement_timeout", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; timeout: string }>(
          `select n.nspname || '.' || p.proname as name, substring(c from '^statement_timeout=(.*)$') as timeout
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join unnest(p.proconfig) c
            where n.nspname in ('public', 'app') and c like 'statement_timeout=%'
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.timeout]))).toEqual(EXCEPTIONS);
    // each is a service_role function (called by the worker with the service key)
    const granted = await asAdmin(async (q) =>
      (
        await q<{ name: string }>(
          `select n.nspname || '.' || p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname || '.' || p.proname = any($1) and has_function_privilege('service_role', p.oid, 'execute')`,
          [Object.keys(EXCEPTIONS)],
        )
      ).rows.map((r) => r.name),
    );
    expect(granted.sort()).toEqual(Object.keys(EXCEPTIONS).sort());
  });

  it("the exception works only when lifted before the call (what PostgREST does), never from inside the function", async () => {
    // a function with its own longer timeout, called under a short one: still stopped
    const inside = await pgError(
      asAdmin(async (q) => {
        await q("create or replace function pg_temp.ans645_sleep() returns int language plpgsql set statement_timeout = '5s' as $$ begin perform pg_sleep(0.4); return 1; end $$");
        await q("set local statement_timeout = '100ms'");
        await q("select pg_temp.ans645_sleep()");
      }),
    );
    expect(inside.code).toBe("57014");
    // the same value set by a statement before the call (PostgREST's hoisting of the function's setting): runs to the end
    const lifted = await asAdmin(async (q) => {
      await q("create or replace function pg_temp.ans645_sleep() returns int language plpgsql set statement_timeout = '5s' as $$ begin perform pg_sleep(0.4); return 1; end $$");
      await q("set local statement_timeout = '100ms'");
      await q("select set_config('statement_timeout', '5s', true)");
      return (await q<{ r: number }>("select pg_temp.ans645_sleep() as r")).rows[0].r;
    });
    expect(lifted).toBe(1);
  });
});
