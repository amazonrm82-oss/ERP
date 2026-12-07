import { afterAll, describe, expect, it } from "vitest";
import { asAdmin, asAnon, closePool, pgError } from "./helpers";

afterAll(closePool);

/**
 * Structural rules. These fail the moment a future migration adds a table or
 * a function and forgets to lock it down.
 */
describe("schema guards", () => {
  it("every table in public has row level security enabled", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ relname: string }>(`
          select c.relname
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
          order by 1`)
      ).rows.map((r) => r.relname),
    );
    expect(rows).toEqual([]);
  });

  // RVW-15: the live project has RLS on every table of schema app; the repo must match, and a
  // future app table must not forget it. Not FORCEd: the security definer functions that use
  // these tables run as the table owner and must keep bypassing RLS.
  it("every table in schema app has row level security enabled, not forced, and owned by the function owner", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; owner: string }>(`
          select c.relname, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'app' and c.relkind in ('r', 'p')
          order by 1`)
      ).rows,
    );
    expect(rows.length).toBeGreaterThanOrEqual(9);
    expect(rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
    expect(rows.filter((r) => r.relforcerowsecurity).map((r) => r.relname)).toEqual([]);
    const definerOwners = await asAdmin(async (q) =>
      (
        await q<{ owner: string }>(`
          select distinct pg_get_userbyid(p.proowner) as owner
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('app', 'public') and p.prosecdef
            -- M1 (API-02 review): the three API inner functions are owned by authenticated on purpose; checked on their own below
            and p.proowner <> 'authenticated'::regrole`)
      ).rows.map((r) => r.owner),
    );
    expect(definerOwners.length).toBeGreaterThan(0);
    for (const r of rows) expect(definerOwners).toContain(r.owner);
    // an invoker function or trigger reading an app table would silently see 0 rows under RLS
    const pattern = `app\\.(${rows.map((r) => r.relname).join("|")})\\M`;
    const invokers = await asAdmin(async (q) =>
      (
        await q<{ fn: string }>(
          `select n.nspname || '.' || p.proname as fn
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname in ('app', 'public') and not p.prosecdef and p.prosrc ~ $1
           order by 1`,
          [pattern],
        )
      ).rows.map((r) => r.fn),
    );
    expect(invokers).toEqual([]);
  });

  it("API-02 (H1): the role authenticated owns exactly the three API inner functions and nothing else, each with its ACL", async () => {
    // pg_shdepend lists every object of this database with an owner (tables, functions, types, schemas, sequences ...)
    const owned = await asAdmin(async (q) =>
      (
        await q<{ what: string }>(`
          select case when d.classid = 'pg_proc'::regclass then 'function ' || d.objid::regprocedure::text
                      else d.classid::regclass::text || ' ' || d.objid::text end as what
            from pg_shdepend d
           where d.refobjid = 'authenticated'::regrole and d.deptype = 'o'
             and d.dbid = (select oid from pg_database where datname = current_database())
           order by 1`)
      ).rows.map((r) => r.what),
    );
    expect(owned).toEqual([
      "function app.api_as_get(uuid,text,uuid,text[])",
      "function app.api_as_list(uuid,text,jsonb,text[],text[])",
      "function app.api_as_write(uuid,text,text,uuid,jsonb,text[],text)",
    ]);
    const acl = await asAdmin(async (q) =>
      (
        await q<{ fn: string; acl: string; definer: boolean; config: string[]; auth: boolean }>(`
          select p.oid::regprocedure::text as fn, p.proacl::text as acl, p.prosecdef as definer, p.proconfig as config,
                 has_function_privilege('authenticated', p.oid, 'execute') as auth
            from pg_proc p where p.proowner = 'authenticated'::regrole order by 1`)
      ).rows,
    );
    expect(acl.length).toBe(3);
    for (const row of acl) expect(row).toEqual({ fn: row.fn, acl: "{postgres=X/authenticated}", definer: true, config: ['search_path=""'], auth: false });
    // the check app.api_call makes before each call holds for all three
    const ok = await asAdmin(async (q) =>
      (await q<{ ok: boolean }>("select bool_and(app.api_inner_ok(p.oid::regprocedure)) as ok from pg_proc p where p.proowner = 'authenticated'::regrole")).rows[0].ok);
    expect(ok).toBe(true);
  });

  it("every tenant table except the outbox has a select policy", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ table_name: string }>(`
          select c.table_name
          from information_schema.columns c
          where c.table_schema = 'public' and c.column_name = 'organization_id'
            and c.table_name <> 'outbox_events'
            and not exists (
              select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.table_name and p.cmd in ('SELECT', 'ALL'))
          order by 1`)
      ).rows.map((r) => r.table_name),
    );
    expect(rows).toEqual([]);
  });

  it("anon has no privilege on any table or column", async () => {
    const result = await asAdmin(async (q) => {
      const tables = await q(`
        select table_name, privilege_type from information_schema.role_table_grants
        where table_schema = 'public' and grantee = 'anon'`);
      const columns = await q(`
        select table_name, column_name from information_schema.column_privileges
        where table_schema = 'public' and grantee = 'anon'`);
      return { tables: tables.rows, columns: columns.rows };
    });
    expect(result.tables).toEqual([]);
    expect(result.columns).toEqual([]);
  });

  it("anon cannot execute any function in public or app, but the health check and the public price list", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ fn: string }>(`
          select n.nspname || '.' || p.proname as fn
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'app') and has_function_privilege('anon', p.oid, 'execute')
          order by 1`)
      ).rows.map((r) => r.fn),
    );
    // OPS-05, owner (72) ב: public.health_check is the ONLY function anon may execute. The uptime route calls it with the anon
    // key; it answers true and reads nothing (test 289 pins it). LND-13 (owner, 11 November 2026): public.plans_public is the
    // second, the landing page's price list (only the public fields of available and coming-soon plans; test 344 pins it).
    // Never add another name here without the owner's approval.
    expect(rows).toEqual(["public.health_check", "public.plans_public"]);
  });

  it("anon is refused at run time too", async () => {
    expect((await pgError(asAnon((q) => q("select * from public.leads")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select * from public.plans")))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.create_organization('x')")))).code).toBe("42501");
  });

  it("every SECURITY DEFINER function pins its search_path", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ fn: string }>(`
          select n.nspname || '.' || p.proname as fn
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ('public', 'app') and p.prosecdef
            and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
          order by 1`)
      ).rows.map((r) => r.fn),
    );
    expect(rows).toEqual([]);
  });

  it("authenticated cannot write the tables that belong to the server", async () => {
    const checks: [string, string][] = [
      ["public.outbox_events", "select"],
      ["public.outbox_events", "insert"],
      ["public.audit_log", "insert"],
      ["public.audit_log", "update"],
      ["public.audit_log", "delete"],
      ["public.subscriptions", "insert"],
      ["public.subscriptions", "update"],
      ["public.subscriptions", "delete"],
      ["public.org_usage", "update"],
      ["public.organizations", "insert"],
      ["public.organizations", "delete"],
      ["public.memberships", "insert"],
      ["public.invitations", "insert"],
      ["public.plans", "insert"],
      ["public.plans", "update"],
      ["public.profiles", "insert"],
      ["public.notifications", "insert"],
    ];
    const allowed = await asAdmin(async (q) => {
      const out: string[] = [];
      for (const [table, privilege] of checks) {
        const res = await q<{ ok: boolean }>("select has_table_privilege('authenticated', $1, $2) as ok", [
          table,
          privilege,
        ]);
        if (res.rows[0].ok) out.push(`${privilege} on ${table}`);
      }
      return out;
    });
    expect(allowed).toEqual([]);
  });

  it("authenticated cannot update the protected columns", async () => {
    const checks: [string, string][] = [
      ["public.organizations", "status"],
      ["public.organizations", "slug"],
      ["public.organizations", "deleted_at"],
      ["public.memberships", "organization_id"],
      ["public.memberships", "user_id"],
      ["public.profiles", "email"],
      ["public.invitations", "role"],
      ["public.invitations", "accepted_at"],
      ["public.invitations", "token_hash"],
      ["public.notifications", "user_id"],
      ["public.activities", "organization_id"],
      ["public.activities", "created_by"],
    ];
    const allowed = await asAdmin(async (q) => {
      const out: string[] = [];
      for (const [table, column] of checks) {
        const res = await q<{ ok: boolean }>(
          "select has_column_privilege('authenticated', $1, $2, 'update') as ok",
          [table, column],
        );
        if (res.rows[0].ok) out.push(`${table}.${column}`);
      }
      return out;
    });
    expect(allowed).toEqual([]);
  });
});
