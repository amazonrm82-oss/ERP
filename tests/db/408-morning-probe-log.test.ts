import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

// TEMP-DOC06-PROBE (owner (500) א): the Morning sandbox probe's log lines. Only the platform owner with aal2 writes them; they
// hold ids and outcome codes only, from closed shapes. Remove with the probe after DOC-06 sandbox checks are verified.
describe("platform_log_morning_probe (TEMP-DOC06-PROBE)", () => {
  type U = { id: string; email: string };
  let platformOwner: U, support: U, businessOwner: U;
  let org: string;

  const log = (u: U, args: unknown[], mfa = true) =>
    (mfa ? asMfaUser : asUser)(u.id, (q) => q("select public.platform_log_morning_probe($1, $2, $3, $4, $5, $6)", args));
  const lines = (action: string) => asAdmin((q) => count(q, "select 1 from app.platform_log where action = $1 and organization_id = $2", [action, org]));

  beforeAll(async () => {
    platformOwner = await createUser("probe-powner");
    support = await createUser("probe-support");
    businessOwner = await createUser("probe-owner");
    org = await createOrg(businessOwner.id, "עסק בדיקת Morning");
    await asAdmin(async (q) => {
      for (const [u, role] of [[platformOwner, "owner"], [support, "support"]] as const) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]);
      }
    });
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1)", [[platformOwner.id, support.id]]));
  });

  it("writes the start and end lines for the platform owner with aal2, ids and codes only", async () => {
    await log(platformOwner, [org, "start", null, null, null, null]);
    await log(platformOwner, [
      org,
      "end",
      "done",
      "cli-0001",
      ["doc-1", "doc-2"],
      JSON.stringify({ client_create: "ok:201", receipt: "refused:400", receipt_retry: "ok:201", client_deactivate: "skipped" }),
    ]);
    expect(await lines("morning_probe.start")).toBe(1);
    const entry = await asAdmin(
      async (q) =>
        (await q<{ actor_id: string; details: Record<string, unknown> }>("select actor_id, details from app.platform_log where action = 'morning_probe.end' and organization_id = $1", [org])).rows[0],
    );
    expect(entry.actor_id).toBe(platformOwner.id);
    expect(entry.details).toEqual({
      result: "done",
      client_id: "cli-0001",
      document_ids: ["doc-1", "doc-2"],
      steps: { client_create: "ok:201", receipt: "refused:400", receipt_retry: "ok:201", client_deactivate: "skipped" },
    });
  });

  it("refuses everyone else: no aal2, platform support, a business owner, anon, service role", async () => {
    expect((await pgError(log(platformOwner, [org, "start", null, null, null, null], false))).code).toBe("42501");
    expect((await pgError(log(support, [org, "start", null, null, null, null]))).code).toBe("42501");
    expect((await pgError(log(businessOwner, [org, "start", null, null, null, null]))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.platform_log_morning_probe($1, 'start', null, null, null, null)", [org])))).code).toBe("42501");
    expect((await pgError(asService((q) => q("select public.platform_log_morning_probe($1, 'start', null, null, null, null)", [org])))).code).toBe("42501");
  });

  it("takes only closed shapes: no names, amounts or free text", async () => {
    const bad: unknown[][] = [
      [org, "middle", null, null, null, null],
      [null, "start", null, null, null, null],
      [org, "end", "Done!", null, null, null],
      [org, "end", null, "לקוח בדיקה", null, null],
      [org, "end", null, null, ["a", "b", "c", "d", "e"], null],
      [org, "end", null, null, ["has space"], null],
      [org, "end", null, null, null, JSON.stringify({ invoice: "ok:201", amount: "ok" })],
      [org, "end", null, null, null, JSON.stringify({ invoice: "1.18" })],
      [org, "end", null, null, null, JSON.stringify({ invoice: 201 })],
      [org, "end", null, null, null, JSON.stringify(["ok"])],
    ];
    for (const args of bad) expect((await pgError(log(platformOwner, args))).code).toBe("22023");
  });

  it("is executable by authenticated only (not anon), security definer with an empty search_path", async () => {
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
    expect(fn[0]).toMatchObject({ definer: true, anon: false, authed: true });
    expect(fn[0].config).toContain('search_path=""');
  });
});
