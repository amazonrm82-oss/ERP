import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, asAdmin, asMfaUser, asService, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type RateAnswer = { ok: boolean; answer?: { status: number } };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * Owner 1118 (migrations _mfa_reset_api_keys.sql and _mfa_reset_api_keys_validate.sql): a two-step verification reset
 * revokes the person's live API keys (reason mfa_reset): an owner's/admin's reset in that business only, platform
 * support's in every business. Other people's keys stay; the key answers 401 at once; one `system` notice per business.
 */
describe("a two-step verification reset revokes the person's API keys (owner 1118)", () => {
  let owner: U, admin: U, member: U, colleague: U, lone: U, support: U, customer: U, ownerB: U;
  let org: string, orgA: string, orgB: string;

  const giveFactor = (userId: string) => asAdmin((q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [userId]));
  const makeKey = async (user: U, target: string) => {
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const id = await asAdmin(async (q) => {
      const k = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, true, $4, $2) returning id",
        [target, user.id, token.slice(0, 13), ["lead"]])).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, target, sha(token)]);
      return k;
    });
    return { id, token };
  };
  const keyRow = (id: string) =>
    asAdmin(async (q) => (await q<{ revoked_at: string | null; revoked_by: string | null; revoked_reason: string | null }>(
      "select revoked_at, revoked_by, revoked_reason from public.api_keys where id = $1", [id])).rows[0]);
  const rate = (token: string) =>
    asService(async (q) => (await q<{ r: RateAnswer }>("select public.api_rate_take($1, null) as r", [sha(token)])).rows[0].r);
  const check = (token: string) =>
    asAdmin(async (q) => (await q<{ r: RateAnswer }>("select app.api_key_check($1, 'lead', false) as r", [sha(token)])).rows[0].r);
  const notices = (userId: string, orgId: string) =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and entity_type = 'api_key' and title = 'מפתחות ה-API שלך בוטלו'", [orgId, userId]));

  beforeAll(async () => {
    owner = await createUser("mfa-key-owner");
    org = await createOrg(owner.id, "עסק מפתחות");
    admin = await addMember(org, owner.id, "admin");
    member = await addMember(org, owner.id, "member");
    colleague = await addMember(org, owner.id, "member");
    lone = await addMember(org, owner.id, "member", "mfa-key-lone");
    for (const u of [owner, admin, member, colleague, lone]) await giveFactor(u.id);

    support = await createUser("mfa-key-support");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]));
    customer = await createUser("mfa-key-customer");
    orgA = await createOrg(customer.id, "עסק מפתחות א");
    ownerB = await createUser("mfa-key-owner-b");
    orgB = await createOrg(ownerB.id, "עסק מפתחות ב");
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'member', 'active')", [orgB, customer.id]));
    await giveFactor(customer.id);
    await giveFactor(ownerB.id);
    for (const o of [org, orgA, orgB]) {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"api_access\": true}'::jsonb, limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{\"max_api_requests_per_minute\": 1000, \"max_api_requests_per_day\": 100000}'::jsonb where organization_id = $1", [o]));
    }
  });

  it("an admin's reset revokes the member's keys in that business, tells them once, and leaves a colleague's key", async () => {
    const k1 = await makeKey(member, org);
    const k2 = await makeKey(member, org);
    const theirs = await makeKey(colleague, org);
    expect((await rate(k1.token)).ok).toBe(true);
    expect((await check(k1.token)).ok).toBe(true);

    await asMfaUser(admin.id, (q) => q("select public.org_reset_member_mfa($1, $2)", [org, member.id]));

    for (const k of [k1, k2]) {
      expect(await keyRow(k.id)).toMatchObject({ revoked_by: admin.id, revoked_reason: "mfa_reset" });
      expect((await keyRow(k.id)).revoked_at).not.toBeNull();
      const r = await rate(k.token);
      expect([r.ok, r.answer?.status]).toEqual([false, 401]);
      const c = await check(k.token);
      expect([c.ok, c.answer?.status]).toEqual([false, 401]);
    }
    expect(await notices(member.id, org)).toBe(1);
    const body = await asAdmin(async (q) => (await q<{ body: string }>(
      "select body from public.notifications where organization_id = $1 and user_id = $2 and entity_type = 'api_key'", [org, member.id])).rows[0].body);
    expect(body).toBe("האימות הדו-שלבי בחשבון שלך אופס, ולכן מפתחות ה-API שלך בעסק בוטלו. אפשר ליצור מפתח חדש בהגדרות > מפתחות API.");
    expect((await keyRow(theirs.id)).revoked_at).toBeNull();
    expect((await rate(theirs.token)).ok).toBe(true);
    expect(await notices(colleague.id, org)).toBe(0);
  });

  it("platform support's reset revokes the person's keys in every business, with one notice in each, and nobody else's", async () => {
    const inA = await makeKey(customer, orgA);
    const inB = await makeKey(customer, orgB);
    const ownersKey = await makeKey(ownerB, orgB);

    await asMfaUser(support.id, (q) => q("select public.platform_reset_mfa($1, 'אבד הטלפון', 'video_id')", [customer.id]));

    for (const k of [inA, inB]) {
      expect(await keyRow(k.id)).toMatchObject({ revoked_by: null, revoked_reason: "mfa_reset" });
      const r = await rate(k.token);
      expect([r.ok, r.answer?.status]).toEqual([false, 401]);
    }
    expect(await notices(customer.id, orgA)).toBe(1);
    expect(await notices(customer.id, orgB)).toBe(1);
    expect((await keyRow(ownersKey.id)).revoked_at).toBeNull();
    expect(await notices(ownerB.id, orgB)).toBe(0);
  });

  it("a person with no live key gets no notice; an already revoked key keeps its first reason", async () => {
    const old = await makeKey(lone, org);
    await asMfaUser(owner.id, (q) => q("select public.api_key_revoke($1, $2)", [org, old.id]));
    await asMfaUser(owner.id, (q) => q("select public.org_reset_member_mfa($1, $2)", [org, lone.id]));
    expect((await keyRow(old.id)).revoked_reason).toBe("manual");
    expect(await notices(lone.id, org)).toBe(0);
  });

  it("the reason is checked by a validated constraint, and the helper is not callable by API roles", async () => {
    const bad = await pgError(asAdmin((q) => q("update public.api_keys set revoked_at = now(), revoked_reason = 'nope' where organization_id = $1 and revoked_at is null", [org])));
    expect(bad.code).toBe("23514");
    const meta = await asAdmin(async (q) => (await q<{ v: boolean; a: boolean; b: boolean; c: boolean; d: boolean }>(
      `select (select convalidated from pg_constraint where conname = 'api_keys_revoke_shape') as v,
              has_function_privilege('anon', 'app.api_keys_revoke_mfa_reset(uuid, uuid)', 'execute') as a,
              has_function_privilege('authenticated', 'app.api_keys_revoke_mfa_reset(uuid, uuid)', 'execute') as b,
              has_function_privilege('service_role', 'app.api_keys_revoke_mfa_reset(uuid, uuid)', 'execute') as c,
              (select prosecdef from pg_proc where oid = 'app.api_keys_revoke_mfa_reset(uuid, uuid)'::regprocedure) as d`)).rows[0]);
    expect(meta).toEqual({ v: true, a: false, b: false, c: false, d: true });
    // the two public functions keep their grants
    const grants = await asAdmin(async (q) => (await q<{ a: boolean; b: boolean; c: boolean; d: boolean }>(
      `select has_function_privilege('anon', 'public.org_reset_member_mfa(uuid, uuid)', 'execute') as a,
              has_function_privilege('authenticated', 'public.org_reset_member_mfa(uuid, uuid)', 'execute') as b,
              has_function_privilege('anon', 'public.platform_reset_mfa(uuid, text, text)', 'execute') as c,
              has_function_privilege('authenticated', 'public.platform_reset_mfa(uuid, text, text)', 'execute') as d`)).rows[0]);
    expect(grants).toEqual({ a: false, b: true, c: false, d: true });
  });
});
