import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Feed = { ok: boolean; reason?: string };

const sha = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

/**
 * CAL-07 follow-up (owner 1118, migration _mfa_recover_calendar_feed.sql, pasted by hand): a recovery with a backup code
 * turns off the person's secret calendar links in every business. A wrong code turns nothing off, other people's links
 * stay, and the person's API keys are not revoked (that answer names a reset by someone else).
 */
describe("a backup-code recovery turns off the person's calendar links (CAL-07, owner 1118)", () => {
  let person: U, ownerB: U, colleague: U;
  let orgA: string, orgB: string;

  const giveFactor = (userId: string) => asAdmin((q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [userId]));
  const create = (userId: string, orgId: string) =>
    asMfaUser(userId, async (q) => (await q<{ token: string }>("select public.calendar_feed_create($1) as token", [orgId])).rows[0].token);
  const feed = (token: string) =>
    asService(async (q) => (await q<{ feed: Feed }>("select public.calendar_feed_events($1) as feed", [token])).rows[0].feed);
  const liveFeeds = (userId: string) =>
    asAdmin((q) => count(q, "select 1 from app.calendar_feeds where user_id = $1 and token_hash is not null", [userId]));
  const codes = (userId: string) =>
    asMfaUser(userId, async (q) => (await q<{ r: string[] }>("select public.mfa_recovery_codes_create() as r")).rows[0].r);
  const recover = (userId: string, code: string) =>
    asUser(userId, async (q) => (await q<{ r: { ok: boolean; reason?: string } }>("select public.mfa_recover($1) as r", [code])).rows[0].r);

  beforeAll(async () => {
    person = await createUser("rec-cf-person");
    orgA = await createOrg(person.id, "עסק שחזור א");
    ownerB = await createUser("rec-cf-owner-b");
    orgB = await createOrg(ownerB.id, "עסק שחזור ב");
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'member', 'active')", [orgB, person.id]));
    colleague = await createUser("rec-cf-colleague");
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'member', 'active')", [orgA, colleague.id]));
    for (const u of [person, ownerB, colleague]) await giveFactor(u.id);
  });

  it("a wrong code turns nothing off; the right code turns the person's links off in every business, and nobody else's", async () => {
    const inA = await create(person.id, orgA);
    const inB = await create(person.id, orgB);
    const theirs = await create(colleague.id, orgA);
    const mine = await codes(person.id);

    expect((await recover(person.id, "0000-0000-0000")).reason).toBe("wrong");
    expect(await liveFeeds(person.id)).toBe(2);
    expect((await feed(inA)).ok).toBe(true);

    expect(await recover(person.id, mine[0])).toEqual({ ok: true });
    expect((await feed(inA)).ok).toBe(false);
    expect((await feed(inB)).ok).toBe(false);
    expect(await liveFeeds(person.id)).toBe(0);
    expect((await feed(theirs)).ok).toBe(true);
    expect(await liveFeeds(colleague.id)).toBe(1);
  });

  it("the recovery revokes no API key of the person", async () => {
    const who = await createUser("rec-cf-keys");
    const org = await createOrg(who.id, "עסק מפתחות שחזור");
    await giveFactor(who.id);
    const token = `mxz_live_${randomBytes(32).toString("base64url")}`;
    const keyId = await asAdmin(async (q) => {
      const k = (await q<{ id: string }>(
        "insert into public.api_keys (organization_id, user_id, name, key_prefix, read_only, objects, created_by) values ($1, $2, 'test', $3, true, $4, $2) returning id",
        [org, who.id, token.slice(0, 13), ["lead"]])).rows[0].id;
      await q("insert into app.api_key_secrets (api_key_id, organization_id, key_sha256) values ($1, $2, $3)", [k, org, sha(token)]);
      return k;
    });
    const mine = await codes(who.id);
    expect(await recover(who.id, mine[0])).toEqual({ ok: true });
    const key = await asAdmin(async (q) => (await q<{ revoked_at: string | null }>("select revoked_at from public.api_keys where id = $1", [keyId])).rows[0]);
    expect(key.revoked_at).toBeNull();
  });

  it("the function keeps 0015's grants and calls the calendar helper", async () => {
    const grants = await asAdmin(async (q) =>
      (await q<{ a: boolean; b: boolean; s: string }>(
        `select has_function_privilege('anon', 'public.mfa_recover(text)', 'execute') as a,
                has_function_privilege('authenticated', 'public.mfa_recover(text)', 'execute') as b,
                prosrc as s from pg_proc where oid = 'public.mfa_recover(text)'::regprocedure`,
      )).rows[0]);
    expect(grants.a).toBe(false);
    expect(grants.b).toBe(true);
    expect(grants.s).toContain("perform app.calendar_feeds_revoke_user(v_user);");
  });
});
