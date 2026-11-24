import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asMfaUser, asService, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

// DOC-06, owner (500) א (_morning_probe_log_revoke.sql): the temporary Morning sandbox probe is removed from the app. Its log
// function stays (the lines it wrote stay in app.platform_log), but no person may call it (no anon or authenticated grant), the
// platform owner with aal2 included.
describe("platform_log_morning_probe after the probe's removal", () => {
  type U = { id: string; email: string };
  let platformOwner: U, businessOwner: U;
  let org: string;

  beforeAll(async () => {
    platformOwner = await createUser("probe-gone-powner");
    businessOwner = await createUser("probe-gone-owner");
    org = await createOrg(businessOwner.id, "עסק בלי בדיקת Morning");
    await asAdmin((q) =>
      q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = excluded.role", [platformOwner.id]),
    );
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [platformOwner.id]));
  });

  it("authenticated cannot execute it: not the platform owner with aal2, not a business owner; nor anon or the service role", async () => {
    const call = "select public.platform_log_morning_probe($1, 'start', null, null, null, null)";
    for (const user of [platformOwner, businessOwner]) {
      expect((await pgError(asMfaUser(user.id, (q) => q(call, [org])))).code).toBe("42501");
    }
    expect((await pgError(asAnon((q) => q(call, [org])))).code).toBe("42501");
    expect((await pgError(asService((q) => q(call, [org])))).code).toBe("42501");
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from app.platform_log where action like 'morning_probe.%' and organization_id = $1", [org])).rows[0].n)).toBe(0);
  });

  it("is kept (security definer, empty search_path) with no execute grant to anon or authenticated", async () => {
    const fn = await asAdmin(
      async (q) =>
        (
          await q<{ definer: boolean; config: string[] | null; anon: boolean; authed: boolean }>(
            `select p.prosecdef as definer, p.proconfig as config,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authed
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'platform_log_morning_probe'`,
          )
        ).rows,
    );
    expect(fn).toHaveLength(1);
    // the service role keeps the grant every function has (021370 revoked public and anon only); the body refuses it (no aal2)
    expect(fn[0]).toMatchObject({ definer: true, anon: false, authed: false });
    expect(fn[0].config).toContain('search_path=""');
  });
});
