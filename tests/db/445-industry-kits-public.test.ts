import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INDUSTRY_KITS } from "@/features/industry-templates/kits";
import { publicKitOf } from "@/features/landing/industry-kits-public";

import { asAdmin, asAnon, asMfaUser, asService, asUser, closePool, createUser, pgError } from "./helpers";

// ADM-06, owner (618) ב and (620) א (migration 021439): the industry pages read the published, not hidden kits through one
// service_role function with no arguments; only the public fields; a total read limit a minute.

const K = "adm06c_kit";
// md5(prosrc) of the reviewed body of public.industry_kits_public (migration 20261006021439_industry_kits_public.sql). A change
// to the function (body, settings or grants) needs a fresh independent review of what it answers before this pin moves.
const REVIEWED_BODY_MD5 = "8a0f77945efbed30d9833cc44b13048e";
const staffIds: string[] = [];
type Kit = { key: string; title: string };
type Answer = { kits?: Kit[]; refused?: string };

afterAll(async () => {
  await asAdmin(async (q) => {
    // the versions refuse a delete for everyone (trigger); the test's own rows go with the triggers set aside
    await q("set local session_replication_role = replica");
    await q("delete from app.industry_template_versions where key = $1", [K]);
    await q("delete from app.industry_template_keys where key = $1", [K]);
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
    await q("delete from app.industry_kit_page_reads");
  });
  await closePool();
});

const read = () => asService(async (q) => (await q<{ a: Answer }>("select public.industry_kits_public() as a")).rows[0].a);
const resetReads = () => asAdmin((q) => q("delete from app.industry_kit_page_reads"));

describe("ADM-06: the industry pages' published kits", () => {
  let owner: { id: string };
  let alice: { id: string };

  beforeAll(async () => {
    owner = await createUser("adm06c-owner");
    staffIds.push(owner.id);
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = excluded.role", [owner.id]));
    alice = await createUser("adm06c-alice");
    await resetReads();
  });

  it("answers the code's kits with the public fields only, and nothing else", async () => {
    const answer = await read();
    expect(Object.keys(answer)).toEqual(["kits"]);
    const kits = answer.kits!.filter((k) => !k.key.startsWith("adm06"));
    // the kits only (no FLD-05 template), in the list's order, exactly the public projection of each
    expect(kits).toEqual(INDUSTRY_KITS.map((k) => JSON.parse(JSON.stringify(publicKitOf(k)))));
    const json = JSON.stringify(answer);
    for (const word of ["price", "body", "subject", "intro", "probability", "buffer", "options", "trigger", "actions", "note", "version", "created", "published", "hidden"]) {
      expect(json, word).not.toContain(`"${word}`);
    }
  });

  it("a draft or a hidden kit is left out; the newest published version is shown", async () => {
    const clinic = await asAdmin(async (q) => (await q<{ b: Record<string, unknown> & { template: Record<string, unknown> } }>("select app.industry_kit('clinic') as b")).rows[0].b);
    const body = (title: string) => ({ ...clinic, template: { ...clinic.template, industry: K, title } });
    const save = (title: string) =>
      asMfaUser(owner.id, (q) => q("select public.platform_save_industry_template($1, 'kit', $2::jsonb, null, null)", [K, JSON.stringify(body(title))]));
    const publish = (version: number) => asMfaUser(owner.id, (q) => q("select public.platform_publish_industry_template($1, $2)", [K, version]));
    const shown = async () => (await read()).kits!.find((k) => k.key === K);

    await save("ערכת בדיקה 1");
    expect(await shown()).toBeUndefined();
    await publish(1);
    expect((await shown())?.title).toBe("ערכת בדיקה 1");
    await save("ערכת בדיקה 2");
    expect((await shown())?.title).toBe("ערכת בדיקה 1");
    await publish(2);
    expect((await shown())?.title).toBe("ערכת בדיקה 2");
    await asMfaUser(owner.id, (q) => q("select public.platform_set_industry_template_hidden($1, true)", [K]));
    expect(await shown()).toBeUndefined();
    // the code's kits are still there
    expect((await read()).kits!.map((k) => k.key)).toEqual(expect.arrayContaining(["clinic", "studio"]));
  });

  it("is plpgsql, volatile, definer, no arguments, search_path '', returns jsonb, with the reviewed body; only service_role executes", async () => {
    const [fn] = await asAdmin(async (q) =>
      (
        await q<{ md5: string; lang: string; volatile: string; definer: boolean; nargs: number; rettype: string; config: string[] | null }>(`
          select md5(p.prosrc) as md5, l.lanname as lang, p.provolatile as volatile, p.prosecdef as definer,
                 p.pronargs as nargs, p.prorettype::regtype::text as rettype, p.proconfig as config
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
          where n.nspname = 'public' and p.proname = 'industry_kits_public'`)
      ).rows,
    );
    expect(fn).toEqual({ md5: REVIEWED_BODY_MD5, lang: "plpgsql", volatile: "v", definer: true, nargs: 0, rettype: "jsonb", config: ['search_path=""'] });
    const roles = await asAdmin(async (q) =>
      (await q<{ r: string }>("select r from unnest(array['anon', 'authenticated', 'service_role', 'postgres']) r where has_function_privilege(r, 'public.industry_kits_public()', 'execute') order by r")).rows.map((x) => x.r),
    );
    expect(roles).toEqual(["postgres", "service_role"]);
    // and nothing granted to PUBLIC
    const acl = await asAdmin(async (q) =>
      (await q<{ g: string }>("select coalesce(pg_get_userbyid(a.grantee), 'public') as g from pg_proc p, aclexplode(p.proacl) a where p.oid = 'public.industry_kits_public()'::regprocedure and a.grantee = 0")).rows,
    );
    expect(acl).toEqual([]);
  });

  it("only the service role may call it; no argument", async () => {
    expect((await pgError(asAnon((q) => q("select public.industry_kits_public()")))).code).toBe("42501");
    expect((await pgError(asUser(alice.id, (q) => q("select public.industry_kits_public()")))).code).toBe("42501");
    expect((await pgError(asMfaUser(owner.id, (q) => q("select public.industry_kits_public()")))).code).toBe("42501");
    const args = await asAdmin(async (q) =>
      (await q<{ n: number }>("select pronargs as n from pg_proc where oid = 'public.industry_kits_public()'::regprocedure")).rows[0].n,
    );
    expect(args).toBe(0);
  });

  it("at most 60 reads a minute in total, then {refused: 'rate'}", async () => {
    await resetReads();
    await asAdmin((q) => q("insert into app.industry_kit_page_reads (id, minute, reads) values (1, date_trunc('minute', now()), 59)"));
    expect((await read()).kits).toBeDefined();
    expect(await read()).toEqual({ refused: "rate" });
    // a new minute starts again
    await asAdmin((q) => q("update app.industry_kit_page_reads set minute = minute - interval '1 minute'"));
    expect((await read()).kits).toBeDefined();
    await resetReads();
  });
});
