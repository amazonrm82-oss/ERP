import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

// CHN-04: partner referrals at platform level. A partner's personal link carries its code into the person's own sign-up
// metadata (`signup_partner`); public.create_organization honours it only for the person's first own business, only for an
// active partner, never for the partner's own account, and gives the partner's extra trial days. Platform staff read the
// partners and the businesses each referred; only the platform owner adds and changes partners (logged).

afterAll(closePool);

type U = { id: string; email: string };
type Partner = { id: string; code: string; label: string; active: boolean; trial_extra_days: number; orgs: number; trial: number; active_orgs: number; closed: number };

const staffIds: string[] = [];
const setStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};
const withMeta = async (label: string, meta: Record<string, unknown>) => {
  const user = await createUser(label);
  await asAdmin((q) => q("update auth.users set raw_user_meta_data = raw_user_meta_data || $2::jsonb where id = $1", [user.id, JSON.stringify(meta)]));
  return user;
};
const trialDays = (org: string) =>
  asAdmin(async (q) =>
    Number((await q<{ d: string }>("select round(extract(epoch from (trial_ends_at - now())) / 86400) as d from public.subscriptions where organization_id = $1", [org])).rows[0].d));
const origin = (org: string) =>
  asAdmin(async (q) => (await q<{ partner_id: string | null; trial_extra_days: number | null }>("select partner_id, trial_extra_days from app.org_signup_origins where organization_id = $1", [org])).rows[0] ?? null);

describe("partner referrals (CHN-04)", () => {
  let owner: U, support: U, someone: U, partnerUser: U;
  let partner: { id: string; code: string };

  const add = (u: U, label: string, days = 0, email: string | null = null) =>
    asMfaUser(u.id, async (q) => (await q<{ r: { id: string; code: string } }>("select public.platform_partner_add($1, $2, $3) as r", [label, days, email])).rows[0].r);
  const list = (u: U) => asMfaUser(u.id, async (q) => (await q<{ r: Partner[] }>("select public.platform_partners() as r")).rows[0].r);
  const orgs = (u: U, id: string) => asMfaUser(u.id, async (q) => (await q<{ r: Record<string, unknown>[] }>("select public.platform_partner_orgs($1) as r", [id])).rows[0].r);
  const update = (u: U, id: string, label: string, days: number, active: boolean) =>
    asMfaUser(u.id, async (q) => (await q<{ r: boolean }>("select public.platform_partner_update($1, $2, $3, $4) as r", [id, label, days, active])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("chn4-owner");
    support = await createUser("chn4-support");
    someone = await createUser("chn4-someone");
    partnerUser = await createUser("chn4-partner");
    await setStaff(owner.id, "owner");
    await setStaff(support.id, "support");
    partner = await add(owner, "שותף ראשון", 16, partnerUser.email);
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1)", [staffIds]));
  });

  it("only the platform owner adds and changes partners; every platform role reads; nobody else", async () => {
    expect(partner.code).toMatch(/^[0-9a-f]{16}$/);
    expect((await pgError(add(support, "לא"))).code).toBe("42501");
    expect((await pgError(add(someone, "לא"))).code).toBe("42501");
    expect((await pgError(update(support, partner.id, "x", 0, true))).code).toBe("42501");
    // without the second step: nothing
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_partners()")))).code).toBe("42501");
    expect((await pgError(list(someone))).code).toBe("42501");
    expect((await list(support)).map((p) => p.id)).toContain(partner.id);
    // the table is out of every client's reach
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.partners")))).code).toBe("42501");
    // invalid values
    expect((await pgError(add(owner, "   "))).hint).toBe("partner:label");
    expect((await pgError(add(owner, "שורה\nשנייה"))).hint).toBe("partner:label");
    expect((await pgError(add(owner, "x", 61))).hint).toBe("partner:days");
    expect((await pgError(add(owner, "x", 0, "nobody@example.test"))).hint).toBe("partner:user");
    // logged with ids and values only, never the email
    const log = await asAdmin(async (q) => (await q<{ details: unknown }>("select details from app.platform_log where action = 'partner.add' and details ->> 'partner_id' = $1", [partner.id])).rows);
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain(partnerUser.email);
  });

  it("a referred business gets the extra trial days and is listed under the partner, with its state", async () => {
    const referred = await withMeta("chn4-referred", { signup_partner: partner.code });
    const org = await createOrg(referred.id, "עסק שהופנה");
    expect(await trialDays(org)).toBe(30);
    expect(await origin(org)).toEqual({ partner_id: partner.id, trial_extra_days: 16 });
    const p = (await list(support)).find((x) => x.id === partner.id)!;
    expect(p).toMatchObject({ orgs: 1, trial: 1, active_orgs: 0, closed: 0 });
    const rows = await orgs(support, partner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: org, name: "עסק שהופנה", status: "trial", trial_extra_days: 16, deleted: false });
    expect(await asAdmin(async (q) => (await q("select 1 from app.platform_log where action = 'partner.read' and details ->> 'partner_id' = $1", [partner.id])).rowCount)).toBeGreaterThan(0);
    // a second own business is never referred again
    const second = await createOrg(referred.id, "עסק שני");
    expect(await origin(second)).toBeNull();
    expect(await trialDays(second)).toBe(14);
    // the state moves with the business
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    expect((await list(owner)).find((x) => x.id === partner.id)).toMatchObject({ orgs: 1, trial: 0, closed: 1 });
    await asAdmin((q) => q("update public.organizations set status = 'trial' where id = $1", [org]));
  });

  it("a person is referred at most once, even when 'first own business' comes back (review)", async () => {
    const twice = await withMeta("chn4-twice", { signup_partner: partner.code });
    const first = await createOrg(twice.id, "ראשון");
    expect(await origin(first)).toEqual({ partner_id: partner.id, trial_extra_days: 16 });
    const marker = await asAdmin(async (q) => (await q<{ partner_id: string }>("select partner_id from app.partner_referral_users where user_id = $1", [twice.id])).rows);
    expect(marker).toEqual([{ partner_id: partner.id }]);
    // ownership transferred away: the person owns no business again
    const heir = await addMember(first, twice.id, "admin", "chn4-heir");
    await asMfaUser(twice.id, (q) => q("select public.transfer_ownership($1, $2)", [first, heir.id]));
    expect(await asAdmin(async (q) => (await q("select 1 from public.memberships where user_id = $1 and role = 'owner'", [twice.id])).rowCount)).toBe(0);
    const again = await createOrg(twice.id, "שוב");
    expect(await origin(again)).toBeNull();
    expect(await trialDays(again)).toBe(14);
    expect((await orgs(owner, partner.id)).map((o) => o.id)).not.toContain(again);
    // the marker is out of every client's reach
    expect((await pgError(asUser(twice.id, (q) => q("select * from app.partner_referral_users")))).code).toBe("42501");
  });

  it("no benefit for an unknown or inactive code, a malformed one, or the partner's own account", async () => {
    const unknown = await withMeta("chn4-unknown", { signup_partner: "0123456789abcdef" });
    const a = await createOrg(unknown.id);
    expect(await origin(a)).toBeNull();
    expect(await trialDays(a)).toBe(14);
    const malformed = await withMeta("chn4-bad", { signup_partner: `${partner.code}x` });
    expect(await origin(await createOrg(malformed.id))).toBeNull();
    // the partner's own account
    await asAdmin((q) => q("update auth.users set raw_user_meta_data = raw_user_meta_data || $2::jsonb where id = $1", [partnerUser.id, JSON.stringify({ signup_partner: partner.code })]));
    const own = await createOrg(partnerUser.id);
    expect(await origin(own)).toBeNull();
    expect(await trialDays(own)).toBe(14);
    // switched off: nothing, and the businesses it brought stay listed
    const before = (await orgs(owner, partner.id)).length;
    expect(before).toBeGreaterThan(0);
    expect(await update(owner, partner.id, "שותף ראשון", 16, false)).toBe(true);
    const late = await withMeta("chn4-late", { signup_partner: partner.code });
    expect(await origin(await createOrg(late.id))).toBeNull();
    expect((await orgs(owner, partner.id)).length).toBe(before);
    expect(await update(owner, partner.id, "שותף ראשון", 0, true)).toBe(true);
    // a partner with no benefit still counts the referral, with 0 days
    const plain = await withMeta("chn4-plain", { signup_partner: partner.code });
    const b = await createOrg(plain.id);
    expect(await origin(b)).toEqual({ partner_id: partner.id, trial_extra_days: 0 });
    expect(await trialDays(b)).toBe(14);
    expect((await pgError(orgs(owner, "00000000-0000-0000-0000-000000000000"))).code).toBe("P0002");
    const actions = await asAdmin(async (q) =>
      (await q<{ details: { after: { active: boolean } } }>("select details from app.platform_log where action = 'partner.update' and details ->> 'partner_id' = $1 order by id", [partner.id])).rows);
    expect(actions.map((a2) => a2.details.after.active)).toEqual([false, true]);
  });
});
