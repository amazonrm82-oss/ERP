import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";
import { migrationFile, rerunClosure } from "./rerun";

// ADM-06, owner (616) ב and (617) ב (migration 021438): a saved version is a draft until the platform owner publishes it;
// businesses get the newest published version; the platform owner hides a key from new businesses, and a business that
// applied it keeps what it got.

const staffIds: string[] = [];
const T = "adm06b_tpl";
const A = "adm06b_auto";

type Json = Record<string, unknown>;

afterAll(async () => {
  await asAdmin(async (q) => {
    // the versions refuse a delete for everyone (trigger); the test's own rows go with the triggers set aside
    await q("set local session_replication_role = replica");
    await q("delete from app.industry_template_applications where key = $1", [T]);
    await q("delete from app.industry_template_versions where key = $1", [T]);
    await q("delete from app.industry_template_keys where key = $1", [T]);
    await q("delete from app.automation_template_versions where key = $1", [A]);
    await q("delete from app.automation_template_keys where key = $1", [A]);
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

describe("ADM-06: drafts, publishing and hiding templates", () => {
  let owner: { id: string };
  let support: { id: string };
  let alice: { id: string };
  let bob: { id: string };
  let orgA: string;
  let orgB: string;
  let base: Json & { statuses: string[] };

  const save = (body: Json) =>
    asMfaUser(owner.id, async (q) =>
      (await q<{ r: { version: number; changed: boolean } }>("select public.platform_save_industry_template($1, 'template', $2::jsonb, '[]'::jsonb, null) as r", [T, JSON.stringify(body)]))
        .rows[0].r,
    );
  const publish = (userId: string, version: number, kind = "industry", key = T) =>
    asMfaUser(userId, async (q) => (await q<{ r: Json }>(`select public.platform_publish_${kind}_template($1, $2) as r`, [key, version])).rows[0].r);
  const hide = (userId: string, hidden: boolean, kind = "industry", key = T) =>
    asMfaUser(userId, async (q) => (await q<{ r: boolean }>(`select public.platform_set_${kind}_template_hidden($1, $2) as r`, [key, hidden])).rows[0].r);
  const offered = async (kind: "industry" | "automation", key: string) =>
    asUser(alice.id, async (q) => (await q<{ t: Array<{ key: string; version: number }> }>(`select public.${kind}_templates_current() as t`)).rows[0].t).then((list) =>
      list.find((t) => t.key === key),
    );
  const apply = (userId: string, org: string) => asUser(userId, (q) => q("select public.apply_industry_template($1, $2)", [org, T]));
  const logged = (action: string, key: string) =>
    asAdmin((q) => count(q, "select 1 from app.platform_log where action = $1 and details->>'key' = $2", [action, key]));

  beforeAll(async () => {
    owner = await createUser("adm06b-owner");
    support = await createUser("adm06b-support");
    for (const [u, role] of [
      [owner, "owner"],
      [support, "support"],
    ] as const) {
      staffIds.push(u.id);
      await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]));
    }
    alice = await createUser("adm06b-alice");
    bob = await createUser("adm06b-bob");
    orgA = await createOrg(alice.id, "עסק א");
    orgB = await createOrg(bob.id, "עסק ב");
    const services = await asAdmin(async (q) => (await q<{ b: Json }>("select app.industry_template('services') as b")).rows[0].b);
    base = { ...services, industry: T, title: "תבנית טיוטות" } as unknown as Json & { statuses: string[] };
  });

  it("the versions saved before drafts existed count as published", async () => {
    expect(await asAdmin((q) => count(q, "select 1 from app.industry_template_versions where published_at is null and key not like 'adm06%'"))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.automation_template_versions where published_at is null and key not like 'adm06%'"))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.rollout_flags where key = 'quote_deposit_link' and not enabled and percent = 0"))).toBe(1);
  });

  it("a save is a draft; only the platform owner publishes it; businesses get the newest published version", async () => {
    expect(await save(base)).toEqual({ version: 1, changed: true });
    // a draft only: not offered, not applied, not the database's current
    expect(await offered("industry", T)).toBeUndefined();
    expect((await pgError(apply(alice.id, orgA))).hint).toBe("template:unknown");
    expect(await asAdmin(async (q) => (await q<{ b: Json | null }>("select app.industry_template($1) as b", [T])).rows[0].b)).toBeNull();

    expect((await pgError(publish(support.id, 1))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_publish_industry_template($1, 1)", [T])))).code).toBe("42501");
    expect((await pgError(publish(owner.id, 9))).code).toBe("P0002");
    expect(await publish(owner.id, 1)).toEqual({ version: 1, published: true });
    expect(await publish(owner.id, 1)).toEqual({ version: 1, published: false });
    expect(await logged("industry_template.publish", T)).toBe(1);
    expect(await offered("industry", T)).toMatchObject({ version: 1 });

    // a newer draft changes nothing for businesses until it is published
    const v2 = { ...base, statuses: [...base.statuses, "סטטוס טיוטה"] };
    expect(await save(v2)).toEqual({ version: 2, changed: true });
    await apply(alice.id, orgA);
    expect(await asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1 and name = 'סטטוס טיוטה'", [orgA]))).toBe(0);
    expect(await offered("industry", T)).toMatchObject({ version: 1 });
    expect(await publish(owner.id, 2)).toEqual({ version: 2, published: true });
    await apply(alice.id, orgA);
    expect(await asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1 and name = 'סטטוס טיוטה'", [orgA]))).toBe(1);
    const versions = await asAdmin(async (q) =>
      (await q<{ version: number }>("select version from app.industry_template_applications where key = $1 and organization_id = $2 order by id", [T, orgA])).rows,
    );
    expect(versions.map((v) => v.version)).toEqual([1, 2]);

    // an older draft cannot be published over a newer published version; a restore is a new draft
    expect(await save({ ...v2, title: "גרסה 3" })).toEqual({ version: 3, changed: true });
    expect(await save({ ...v2, title: "גרסה 4" })).toEqual({ version: 4, changed: true });
    expect(await publish(owner.id, 4)).toEqual({ version: 4, published: true });
    const older = await pgError(publish(owner.id, 3));
    expect([older.code, older.hint]).toEqual(["22023", "platform_template:older"]);
    const restored = await asMfaUser(owner.id, async (q) => (await q<{ r: Json }>("select public.platform_restore_industry_template($1, 1) as r", [T])).rows[0].r);
    expect(restored).toEqual({ version: 5, changed: true });
    expect(await asAdmin((q) => count(q, "select 1 from app.industry_template_versions where key = $1 and version = 5 and published_at is null", [T]))).toBe(1);
    expect(await offered("industry", T)).toMatchObject({ version: 4 });

    // the publish stamp never changes once set, and is never removed
    expect((await pgError(asAdmin((q) => q("update app.industry_template_versions set published_at = now() - interval '1 day' where key = $1 and version = 4", [T])))).code).toBe("22023");
    expect((await pgError(asAdmin((q) => q("update app.industry_template_versions set published_at = null where key = $1 and version = 4", [T])))).code).toBe("22023");
  });

  it("a hidden key is not offered or applied; what businesses got stays; unhiding offers it again", async () => {
    const before = await asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1", [orgA]));
    expect((await pgError(hide(support.id, true))).code).toBe("42501");
    expect(await hide(owner.id, true)).toBe(true);
    expect(await hide(owner.id, true)).toBe(false);
    expect(await logged("industry_template.hide", T)).toBe(1);
    expect(await offered("industry", T)).toBeUndefined();
    // applied before or not, it is refused; nothing A had is removed
    expect((await pgError(apply(alice.id, orgA))).hint).toBe("template:hidden");
    expect((await pgError(apply(bob.id, orgB))).hint).toBe("template:hidden");
    expect(await asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1", [orgA]))).toBe(before);
    // the platform still reads it, marked hidden
    const detail = await asMfaUser(support.id, async (q) => (await q<{ d: { hidden: boolean } }>("select public.platform_industry_template($1) as d", [T])).rows[0].d);
    expect(detail.hidden).toBe(true);

    expect(await hide(owner.id, false)).toBe(true);
    expect(await logged("industry_template.unhide", T)).toBe(1);
    expect(await offered("industry", T)).toMatchObject({ version: 4 });
    await apply(bob.id, orgB);
    expect(await asAdmin((q) => count(q, "select 1 from public.lead_statuses where organization_id = $1 and name = 'סטטוס טיוטה'", [orgB]))).toBe(1);
  });

  it("running the migration again never publishes a draft", async () => {
    expect(await save({ ...base, title: "טיוטה לפני הרצה חוזרת" })).toMatchObject({ changed: true });
    const draft = await asAdmin(async (q) =>
      (await q<{ v: number }>("select max(version) as v from app.industry_template_versions where key = $1 and published_at is null", [T])).rows[0].v,
    );
    expect(draft).toBeGreaterThan(0);
    const { sql } = rerunClosure([migrationFile("_template_publish_hide_rollout.sql")]);
    for (let i = 0; i < 2; i++) await asAdmin(async (q) => { for (const text of sql) await q(text); });
    expect(await asAdmin((q) => count(q, "select 1 from app.industry_template_versions where key = $1 and version = $2 and published_at is null", [T, draft]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.rollout_flags where key = 'quote_deposit_link'"))).toBe(1);
  });

  it("automation templates: a draft is not offered until published; a hidden one is not offered", async () => {
    const rule = { name: "טיוטה", trigger: "lead:created", conditions: [], actions: [{ type: "notify", to: "owner", title: "x" }] };
    const dbRule = { name: "טיוטה", entity_type: "lead", trigger_type: "created", trigger_config: {}, conditions: [], actions: [{ type: "notify", to: "owner", title: "x" }] };
    const saved = await asMfaUser(owner.id, async (q) =>
      (await q<{ r: Json }>("select public.platform_save_automation_template($1, 'טיוטה', 'תיאור', null, $2::jsonb, $3::jsonb, null) as r", [A, JSON.stringify(rule), JSON.stringify(dbRule)]))
        .rows[0].r,
    );
    expect(saved).toEqual({ version: 1, changed: true });
    expect(await offered("automation", A)).toBeUndefined();
    expect(await publish(owner.id, 1, "automation", A)).toEqual({ version: 1, published: true });
    expect(await offered("automation", A)).toMatchObject({ version: 1 });
    expect(await hide(owner.id, true, "automation", A)).toBe(true);
    expect(await offered("automation", A)).toBeUndefined();
    expect(await hide(owner.id, false, "automation", A)).toBe(true);
    expect(await offered("automation", A)).toMatchObject({ version: 1 });
    expect(await logged("automation_template.publish", A)).toBe(1);
    expect(await logged("automation_template.hide", A)).toBe(1);
  });
});
