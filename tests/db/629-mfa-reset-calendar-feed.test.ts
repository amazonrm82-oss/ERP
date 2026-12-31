import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addMember, asAdmin, asMfaUser, asService, closePool, count, createOrg, createUser } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Feed = { ok: boolean; reason?: string };

/**
 * CAL-07 follow-up (owner 1116): a two-step verification reset turns off the
 * person's secret calendar links in every business (the hash is cleared), so a
 * link that may be in other hands stops at once. Other people's links stay.
 */
describe("a two-step verification reset turns off the person's calendar links (CAL-07)", () => {
  let owner: U, admin: U, member: U, colleague: U, support: U, customer: U;
  let org: string, orgA: string, orgB: string;

  const giveFactor = (userId: string) => asAdmin((q) => q("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [userId]));
  const create = (userId: string, orgId: string) =>
    asMfaUser(userId, async (q) => (await q<{ token: string }>("select public.calendar_feed_create($1) as token", [orgId])).rows[0].token);
  const feed = (token: string) =>
    asService(async (q) => (await q<{ feed: Feed }>("select public.calendar_feed_events($1) as feed", [token])).rows[0].feed);
  const liveFeeds = (userId: string) =>
    asAdmin((q) => count(q, "select 1 from app.calendar_feeds where user_id = $1 and token_hash is not null", [userId]));

  beforeAll(async () => {
    owner = await createUser("cf-reset-owner");
    org = await createOrg(owner.id, "עסק איפוס");
    admin = await addMember(org, owner.id, "admin");
    member = await addMember(org, owner.id, "member");
    colleague = await addMember(org, owner.id, "member");
    for (const u of [owner, admin, member, colleague]) await giveFactor(u.id);

    support = await createUser("cf-reset-support");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]));
    customer = await createUser("cf-reset-customer");
    orgA = await createOrg(customer.id, "עסק א");
    const ownerB = await createUser("cf-reset-owner-b");
    orgB = await createOrg(ownerB.id, "עסק ב");
    await asAdmin((q) => q("insert into public.memberships (organization_id, user_id, role, status) values ($1, $2, 'member', 'active')", [orgB, customer.id]));
    await giveFactor(customer.id);
    await giveFactor(ownerB.id);
  });

  it("an owner's or admin's reset turns the member's link off; a colleague's link keeps working", async () => {
    const mine = await create(member.id, org);
    const theirs = await create(colleague.id, org);
    expect((await feed(mine)).ok).toBe(true);

    await asMfaUser(admin.id, (q) => q("select public.org_reset_member_mfa($1, $2)", [org, member.id]));

    expect((await feed(mine)).ok).toBe(false);
    expect(await liveFeeds(member.id)).toBe(0);
    expect((await feed(theirs)).ok).toBe(true);
    expect(await liveFeeds(colleague.id)).toBe(1);
  });

  it("platform support's reset turns the person's links off in every business, and nobody else's", async () => {
    const inA = await create(customer.id, orgA);
    const inB = await create(customer.id, orgB);
    const ownersLink = await create(owner.id, org);
    expect((await feed(inA)).ok).toBe(true);
    expect((await feed(inB)).ok).toBe(true);

    await asMfaUser(support.id, (q) => q("select public.platform_reset_mfa($1, 'אבד הטלפון', 'video_id')", [customer.id]));

    expect((await feed(inA)).ok).toBe(false);
    expect((await feed(inB)).ok).toBe(false);
    expect(await liveFeeds(customer.id)).toBe(0);
    expect((await feed(ownersLink)).ok).toBe(true);
  });

  it("the helper is not callable by API roles", async () => {
    const callable = await asAdmin(async (q) =>
      (await q<{ a: boolean; b: boolean; c: boolean }>(
        `select has_function_privilege('anon', 'app.calendar_feeds_revoke_user(uuid)', 'execute') as a,
                has_function_privilege('authenticated', 'app.calendar_feeds_revoke_user(uuid)', 'execute') as b,
                has_function_privilege('service_role', 'app.calendar_feeds_revoke_user(uuid)', 'execute') as c`,
      )).rows[0]);
    expect(callable).toEqual({ a: false, b: false, c: false });
  });
});
