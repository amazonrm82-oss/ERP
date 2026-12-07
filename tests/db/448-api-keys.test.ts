import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Made = { id: string; token: string; prefix: string };

/**
 * API-01 (migration api_keys; owner (522) ב, (527) ב, API-05): the business's API keys. Owners and admins of a writable
 * business whose plan holds `api_access` make a key, for now only for themselves (owner question 639 open, review of
 * e45672db); the token is answered once
 * and only its SHA-256 is kept, in schema app; a member reads their own keys, owners and admins all; only the name changes;
 * a revoke is final; a member who is suspended or becomes a viewer loses their keys. Nothing checks a key yet.
 */
describe("API keys (API-01)", () => {
  let owner: U, admin: U, admin2: U, member: U, viewer: U, outsider: U;
  let org: string, orgB: string;

  const create = (as: U, user: U, opts: { name?: string; readOnly?: boolean; objects?: string[]; expires?: string | null; org?: string } = {}) =>
    asUser(as.id, async (q) => (await q<{ r: Made }>("select public.api_key_create($1, $2, $3, $4, $5, $6) as r", [
      opts.org ?? org, user.id, opts.name ?? "מפתח", opts.readOnly ?? true, opts.objects ?? ["lead", "contact"], opts.expires ?? null,
    ])).rows[0].r);
  const setPlan = (on: boolean, target = org) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('api_access', $2::boolean) where organization_id = $1", [target, on]));
  const revokeAll = () => asAdmin((q) => q("update public.api_keys set revoked_at = now(), revoked_reason = 'manual' where organization_id = $1 and revoked_at is null", [org]));

  beforeAll(async () => {
    owner = await createUser("ak-owner");
    org = await createOrg(owner.id, "עסק מפתחות");
    admin = await addMember(org, owner.id, "admin", "ak-admin");
    member = await addMember(org, owner.id, "member", "ak-member");
    admin2 = await addMember(org, owner.id, "admin", "ak-admin2");
    viewer = await addMember(org, owner.id, "viewer", "ak-viewer");
    outsider = await createUser("ak-outsider");
    orgB = await createOrg(outsider.id, "עסק אחר");
    await setPlan(true);
    await setPlan(true, orgB);
  });

  it("the plan key: pro and business on, personal and basic off, the fallback off", async () => {
    const plans = await asAdmin(async (q) =>
      Object.fromEntries((await q<{ key: string; f: boolean | null }>("select key, (features ->> 'api_access')::boolean as f from public.plans")).rows.map((r) => [r.key, r.f])));
    expect([plans.personal, plans.basic, plans.pro, plans.business]).toEqual([false, false, true, true]);
    expect(Object.values(plans).every((v) => v !== null)).toBe(true);
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'api_access')::boolean as v")).rows[0].v)).toBe(false);
  });

  it("makes a key: the token once, only its hash kept, the prefix shown", async () => {
    const made = await create(admin, admin, { name: "  חיבור לאתר  ", objects: ["deal", "lead", "lead"] });
    expect(made.token).toMatch(/^mxz_live_[A-Za-z0-9_-]{43}$/);
    expect(made.prefix).toBe(made.token.slice(0, 13));
    const row = await asAdmin(async (q) => (await q("select * from public.api_keys where id = $1", [made.id])).rows[0]);
    expect(row).toMatchObject({ organization_id: org, user_id: admin.id, name: "חיבור לאתר", key_prefix: made.prefix, read_only: true, objects: ["lead", "deal"], created_by: admin.id, revoked_at: null, last_used_at: null });
    // no column of the public table holds the token or its hash
    expect(JSON.stringify(row)).not.toContain(made.token);
    const hash = createHash("sha256").update(made.token, "utf8").digest("hex");
    expect(JSON.stringify(row)).not.toContain(hash);
    expect(await asAdmin((q) => count(q, "select 1 from app.api_key_secrets where api_key_id = $1 and key_sha256 = $2", [made.id, hash]))).toBe(1);
    // the audit entry carries no secret either
    const audit = await asAdmin(async (q) => JSON.stringify((await q("select changes from public.audit_log where organization_id = $1 and entity_type = 'api_keys' and entity_id = $2", [org, made.id])).rows));
    expect(audit).not.toBe("[]");
    expect(audit).not.toContain(hash);
    expect(audit).not.toContain(made.token);
    // two keys never share a token
    const other = await create(owner, owner);
    expect(other.token).not.toBe(made.token);
    await revokeAll();
  });

  it("the hash is never readable by a person, nor the secrets table", async () => {
    await create(owner, owner);
    for (const as of [owner, admin, member]) {
      expect((await pgError(asUser(as.id, (q) => q("select key_sha256 from app.api_key_secrets")))).code).toBe("42501");
    }
    const cols = await asAdmin(async (q) => (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'api_keys'")).rows.map((r) => r.c));
    expect(cols.some((c) => /hash|secret|token/.test(c))).toBe(false);
    await revokeAll();
  });

  it("who makes a key, for whom, and the settings", async () => {
    for (const as of [member, viewer, outsider]) {
      expect((await pgError(create(as, as))).code, as.email).toBe("42501");
    }
    // owner question 639 is open: a key only for oneself, whoever the other is
    for (const other of [member, admin2, owner, viewer, outsider]) {
      expect((await pgError(create(admin, other))).hint, other.email).toBe("api_key:self_only");
    }
    expect((await pgError(create(admin, admin, { name: "   " }))).hint).toBe("api_key:name");
    expect((await pgError(create(admin, admin, { name: "x".repeat(61) }))).hint).toBe("api_key:name");
    expect((await pgError(create(admin, admin, { name: "a\u0007b" }))).hint).toBe("api_key:name");
    expect((await pgError(create(admin, admin, { name: "a\u202eb" }))).hint).toBe("api_key:name");
    expect((await pgError(create(admin, admin, { objects: [] }))).hint).toBe("api_key:objects");
    expect((await pgError(create(admin, admin, { objects: ["lead", "invoice"] }))).hint).toBe("api_key:objects");
    expect((await pgError(create(admin, admin, { expires: "2001-01-01T00:00:00Z" }))).hint).toBe("api_key:expires");
    expect((await pgError(create(admin, admin, { expires: new Date(Date.now() + 3 * 365 * 86400_000).toISOString() }))).hint).toBe("api_key:expires");
    // the longest choice of the screen (729 days) passes
    await create(admin, admin, { expires: new Date(Date.now() + 729 * 86400_000).toISOString() });
    const ok = await create(admin, admin, { readOnly: false, objects: ["task", "note", "product", "company"], expires: new Date(Date.now() + 30 * 86400_000).toISOString() });
    const row = await asAdmin(async (q) => (await q("select read_only, objects, expires_at from public.api_keys where id = $1", [ok.id])).rows[0]);
    expect(row.read_only).toBe(false);
    expect(row.objects).toEqual(["company", "task", "note", "product"]);
    expect(row.expires_at).not.toBeNull();
    await create(owner, owner);
    // a read-only business makes none
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect((await pgError(create(owner, owner))).code).toBe("42501");
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await revokeAll();
  });

  it("the plan key is needed to make a key, never to revoke one", async () => {
    const made = await create(admin, admin);
    await setPlan(false);
    try {
      expect((await pgError(create(owner, owner))).hint).toBe("feature:api_access");
      expect(await asUser(admin.id, async (q) => (await q<{ r: { ok: boolean } }>("select public.api_key_revoke($1, $2) as r", [org, made.id])).rows[0].r.ok)).toBe(true);
    } finally {
      await setPlan(true);
    }
  });

  it("at most 20 live keys a business; revoked and expired ones do not count", async () => {
    for (let i = 0; i < 20; i++) await create(i % 2 ? owner : admin2, i % 2 ? owner : admin2, { name: `k${i}` });
    expect((await pgError(create(admin2, admin2))).hint).toBe("api_keys:max");
    const one = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.api_keys where organization_id = $1 and revoked_at is null limit 1", [org])).rows[0].id);
    await asUser(owner.id, (q) => q("select public.api_key_revoke($1, $2)", [org, one]));
    const next = await create(admin2, admin2);
    // an expired key (the clock moved on; the superuser stands in for time) frees its place as well
    await asAdmin(async (q) => {
      await q("alter table public.api_keys disable trigger api_keys_guard");
      await q("update public.api_keys set expires_at = now() - interval '1 minute' where id = $1", [next.id]);
      await q("alter table public.api_keys enable trigger api_keys_guard");
    });
    await create(admin2, admin2);
    await revokeAll();
  });

  it("who reads which keys", async () => {
    // a member's key (made while the owner may still answer 639 otherwise: the superuser stands in)
    const mine = await asAdmin(async (q) => (await q<{ id: string }>("insert into public.api_keys (organization_id, user_id, name, key_prefix, objects) values ($1, $2, 'של חבר', 'mxz_live_MMMM', '{lead}') returning id", [org, member.id])).rows[0]);
    const theirs = await create(admin2, admin2);
    const seen = (as: U) => asUser(as.id, async (q) => (await q<{ id: string }>("select id from public.api_keys where organization_id = $1 and id = any($2::uuid[])", [org, [mine.id, theirs.id]])).rows.map((r) => r.id).sort());
    expect(await seen(owner)).toEqual([mine.id, theirs.id].sort());
    expect(await seen(admin)).toEqual([mine.id, theirs.id].sort());
    expect(await seen(member)).toEqual([mine.id]);
    expect(await seen(viewer)).toEqual([]);
    expect(await seen(outsider)).toEqual([]);
    await revokeAll();
  });

  it("only the name changes; the prefix, settings and owner never do; nothing is inserted or deleted by a person", async () => {
    const made = await create(admin2, admin2);
    expect(await asUser(admin.id, async (q) => (await q("update public.api_keys set name = 'שם חדש' where id = $1", [made.id])).rowCount)).toBe(1);
    // no control, direction or zero-width characters in a name, for every writer
    for (const bad of ["a\u0007b", "a\u200fb", "a\u2066b", "a\ufeffb"]) {
      expect((await pgError(asUser(admin.id, (q) => q("update public.api_keys set name = $2 where id = $1", [made.id, bad])))).hint, JSON.stringify(bad)).toBe("api_key:name");
      expect((await pgError(asAdmin((q) => q("update public.api_keys set name = $2 where id = $1", [made.id, bad])))).hint, JSON.stringify(bad)).toBe("api_key:name");
    }
    expect(await asUser(member.id, async (q) => (await q("update public.api_keys set name = 'שלי' where id = $1", [made.id])).rowCount)).toBe(0);
    for (const set of ["key_prefix = 'mxz_live_XXXX'", "read_only = false", "objects = '{lead}'", "user_id = user_id", "expires_at = now()", "revoked_at = now()", "last_used_at = now()"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`update public.api_keys set ${set} where id = $1`, [made.id])))).code, set).toBe("42501");
    }
    // the server too: settings and the prefix are fixed for every writer
    for (const set of ["key_prefix = 'mxz_live_XXXX'", "read_only = false", "objects = '{lead}'", "user_id = '" + owner.id + "'"]) {
      expect((await pgError(asAdmin((q) => q(`update public.api_keys set ${set} where id = $1`, [made.id])))).hint, set).toBe("api_key:fixed");
    }
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.api_keys (organization_id, user_id, name, key_prefix, objects) values ($1, $2, 'x', 'mxz_live_AAAA', '{lead}')", [org, member.id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.api_keys where id = $1", [made.id])))).code).toBe("42501");
    // the hash cannot be swapped through the app table
    expect((await pgError(asUser(owner.id, (q) => q("update app.api_key_secrets set key_sha256 = repeat('0', 64)")))).code).toBe("42501");
    await revokeAll();
  });

  it("revoke: owners, admins or the key's member; final", async () => {
    const made = await create(admin2, admin2);
    const revoke = (as: U, id = made.id) => asUser(as.id, async (q) => (await q<{ r: { ok: boolean; already: boolean } }>("select public.api_key_revoke($1, $2) as r", [org, id])).rows[0].r);
    expect((await pgError(revoke(member))).code).toBe("42501");
    expect((await pgError(revoke(viewer))).code).toBe("42501");
    expect((await pgError(revoke(outsider))).code).toBe("42501");
    expect(await revoke(admin2)).toEqual({ ok: true, already: false });
    expect(await revoke(owner)).toEqual({ ok: true, already: true });
    const row = await asAdmin(async (q) => (await q("select revoked_at, revoked_by, revoked_reason from public.api_keys where id = $1", [made.id])).rows[0]);
    expect(row.revoked_by).toBe(admin2.id);
    expect(row.revoked_reason).toBe("manual");
    expect((await pgError(asAdmin((q) => q("update public.api_keys set revoked_at = null, revoked_by = null, revoked_reason = null where id = $1", [made.id])))).hint).toBe("api_key:revoked");
    // a revoke works in a read-only business (the safe side)
    const second = await create(owner, owner);
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect(await revoke(owner, second.id)).toEqual({ ok: true, already: false });
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
  });

  it("a member who is suspended or becomes a viewer loses their keys; one who leaves takes them along", async () => {
    const a = await create(admin, admin);
    const b = await create(admin2, admin2);
    const reason = (id: string) => asAdmin(async (q) => (await q<{ r: string | null }>("select revoked_reason as r from public.api_keys where id = $1", [id])).rows[0]?.r);
    // the owner suspends the admin in their own session (the app's path, not the superuser)
    expect(await asUser(owner.id, async (q) => (await q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2 returning user_id", [org, admin.id])).rowCount)).toBe(1);
    expect(await reason(a.id)).toBe("member_inactive");
    expect(await reason(b.id)).toBeNull();
    expect(await asUser(owner.id, async (q) => (await q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2 returning user_id", [org, admin.id])).rowCount)).toBe(1);
    // coming back does not bring the key back
    expect(await reason(a.id)).toBe("member_inactive");
    await asAdmin((q) => q("update public.memberships set role = 'viewer', seat_type = 'view' where organization_id = $1 and user_id = $2", [org, admin2.id]));
    expect(await reason(b.id)).toBe("member_viewer");
    await asAdmin((q) => q("update public.memberships set role = 'admin', seat_type = 'full' where organization_id = $1 and user_id = $2", [org, admin2.id]));
    const c = await create(admin2, admin2);
    await asAdmin((q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, admin2.id]));
    expect(await asAdmin((q) => count(q, "select 1 from public.api_keys where id = $1", [c.id]))).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.api_key_secrets where api_key_id = $1", [c.id]))).toBe(0);
  });

  it("isolation between businesses", async () => {
    const mine = await create(owner, owner);
    const theirs = await create(outsider, outsider, { org: orgB });
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.api_keys where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.api_keys where organization_id = $1", [orgB]))).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("select public.api_key_revoke($1, $2)", [org, mine.id])))).code).toBe("42501");
    // a key of business B named under business A's id is not found
    expect((await pgError(asUser(owner.id, (q) => q("select public.api_key_revoke($1, $2)", [org, theirs.id])))).code).toBe("42501");
    expect(await asUser(outsider.id, async (q) => (await q("update public.api_keys set name = 'x' where organization_id = $1", [org])).rowCount)).toBe(0);
    // a key for someone of another business is refused (only oneself, for now)
    expect((await pgError(create(owner, outsider))).hint).toBe("api_key:self_only");
    await revokeAll();
  });

  it("owner (640) ב: where the business requires two-step verification, only an aal2 session makes a key; existing keys stay", async () => {
    const mfaOwner = await createUser("ak-mfa-owner");
    const mfaOrg = await createOrg(mfaOwner.id, "עסק עם אימות");
    await setPlan(true, mfaOrg);
    const before = await create(mfaOwner, mfaOwner, { org: mfaOrg });
    await asAdmin((q) => q("update public.organizations set require_mfa = true where id = $1", [mfaOrg]));
    // a password-only session has no role there, so it cannot make a key
    expect((await pgError(create(mfaOwner, mfaOwner, { org: mfaOrg }))).code).toBe("42501");
    // the same person after the second step can
    const after = await asMfaUser(mfaOwner.id, async (q) => (await q<{ r: Made }>("select public.api_key_create($1, $2, 'אחרי אימות', true, array['lead'], null) as r", [mfaOrg, mfaOwner.id])).rows[0].r);
    expect(after.token).toMatch(/^mxz_live_/);
    // a key made before the requirement is not revoked by it
    expect(await asAdmin(async (q) => (await q<{ r: string | null }>("select revoked_at as r from public.api_keys where id = $1", [before.id])).rows[0].r)).toBeNull();
  });

  it("functions: no anon, the create and revoke for authenticated only", async () => {
    const grants = await asAdmin(async (q) => (await q<{ f: string; anon: boolean; auth: boolean }>(`
      select p.proname as f, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'api_key%' order by 1`)).rows);
    expect(grants).toEqual([
      { f: "api_key_create", anon: false, auth: true },
      { f: "api_key_revoke", anon: false, auth: true },
    ]);
  });
});
