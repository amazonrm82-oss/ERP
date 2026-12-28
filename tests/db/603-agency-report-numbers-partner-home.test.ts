import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asMfaUser, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Totals = Record<string, number | null>;
type Campaign = { campaign: string | null; leads: number; cost?: number | null };

/**
 * CHN-02, owner (1000) ב and (1002) ב: the monthly report needs only `agency_reports`; its numbers are the business's own
 * leads and won deals, and its cost is the pulled spend plus the campaign costs entered by hand (before VAT, as SEG-03).
 * Owner (1014) ב: the key is in pro and business only.
 * CHN-04, owner (1005) ב: a partner's own account sees its link and referred businesses, and nothing of anyone else.
 */
describe("the monthly report's own numbers (CHN-02, owner (1000) ב, (1002) ב, (1014) ב)", () => {
  let owner: U, member: U;
  let org: string;
  let month: string;

  const report = (u: U) =>
    asUser(u.id, async (q) => {
      const id = (await q<{ r: string }>("select public.agency_report_create($1, $2::date) as r", [org, month])).rows[0].r;
      return (await q<{ r: Record<string, unknown> }>("select public.agency_report_preview($1, $2) as r", [org, id])).rows[0].r;
    });

  beforeAll(async () => {
    owner = await createUser("chn2n-owner");
    org = await createOrg(owner.id, "סוכנות בלי פלטפורמות");
    member = await addMember(org, owner.id, "member", "chn2n-member");
    // the report's key only: no ad platforms at all
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ agency_reports: true, ad_platforms: false })]));
    month = await asAdmin(async (q) => (await q<{ m: string }>("select to_char(date_trunc('month', now() at time zone 'Asia/Jerusalem'), 'YYYY-MM-DD') as m")).rows[0].m);
    await insertLead(owner.id, org, { full_name: "א", campaign: "Winter" });
    await insertLead(owner.id, org, { full_name: "ב", campaign: "winter" });
    await insertLead(owner.id, org, { full_name: "ג", campaign: "קיץ" });
  });

  it("the key is in pro and business only, and the landing page lists it", async () => {
    const keys = await asAdmin(async (q) =>
      (await q<{ k: string; v: unknown }>("select p.key as k, p.features -> 'agency_reports' as v from public.plans p order by 1")).rows);
    const by = Object.fromEntries(keys.map((k) => [k.k, k.v]));
    expect(by).toMatchObject({ personal: false, basic: false, pro: true, business: true });
    expect(by.free ?? false).toBe(false);
    const plans = await asAnon(async (q) => (await q<{ r: { key: string; features: string[] }[] }>("select public.plans_public() as r")).rows[0].r);
    for (const p of plans) expect(p.features.includes("agency_reports"), p.key).toBe(p.key === "pro" || p.key === "business");
  });

  it("works without ad platforms: the business's own leads, the hand costs before VAT, and the pulled spend when present", async () => {
    const plain = await report(owner);
    expect((plain.totals as Totals).leads).toBe(3);
    expect((plain.campaigns as Campaign[]).map((c) => [c.campaign?.toLowerCase(), c.leads]).sort()).toEqual([["winter", 2], ["קיץ", 1]]);
    expect((plain.totals as Totals).cost).toBe(0);

    // a hand cost with VAT for the campaign, one without a campaign (source only), and pulled spend for the campaign
    const source = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.lead_sources where organization_id = $1 limit 1", [org])).rows[0].id);
    const net = await asAdmin(async (q) =>
      Number((await q<{ n: string }>("select app.amount_before_vat(11800, app.vat_rate_at($1::date)) as n", [month])).rows[0].n));
    await asAdmin(async (q) => {
      // a business that charges VAT may type a cost with VAT (SEG-03)
      await q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]);
      await q("insert into public.campaign_costs (organization_id, campaign, month, amount_agorot, amount_includes_vat) values ($1, 'WINTER', $2, 11800, true)", [org, month]);
      await q("insert into public.campaign_costs (organization_id, source_id, month, amount_agorot) values ($1, $2, $3, 5000)", [org, source, month]);
      // a cost of another month never counts
      await q("insert into public.campaign_costs (organization_id, campaign, month, amount_agorot) values ($1, 'Winter', ($2::date - interval '1 month')::date, 99999)", [org, month]);
    });
    const hand = await report(owner);
    expect((hand.totals as Totals).cost).toBe(net + 5000);
    const winter = (hand.campaigns as Campaign[]).find((c) => c.campaign?.toLowerCase() === "winter")!;
    expect(winter).toMatchObject({ leads: 2, cost: net });
    expect(hand.costs_shown).toBe(true);

    await asAdmin((q) =>
      q("insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot) values ($1, 'meta', $2::date, 'c1', 'Winter', 2000)", [org, month]));
    const both = await report(owner);
    expect((both.totals as Totals).cost).toBe(net + 5000 + 2000);
    expect((both.campaigns as Campaign[]).find((c) => c.campaign?.toLowerCase() === "winter")).toMatchObject({ cost: net + 2000 });
    // hand costs never count per platform
    expect((both.platforms as { platform: string; cost: number | null }[]).find((p) => p.platform === "meta")?.cost).toBe(2000);
    // the same rule as SEG-03's report for the hand costs (consistency with report_campaign_roi)
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = feature_overrides || '{\"campaign_costs\": true}'::jsonb where organization_id = $1", [org]));
    const roi = await asUser(owner.id, async (q) =>
      (await q<{ r: { totals: Totals } }>(
        "select public.report_campaign_roi($1, ($2::date)::timestamp at time zone 'Asia/Jerusalem', (($2::date + interval '1 month')::timestamp) at time zone 'Asia/Jerusalem') as r",
        [org, month])).rows[0].r);
    expect(roi.totals.cost).toBe(net + 5000);
  });

  it("only owners and admins get numbers; nobody else reaches them", async () => {
    expect(await asUser(member.id, async (q) =>
      (await q<{ r: unknown }>("select app.agency_report_numbers($1, now() - interval '1 day', now()) as r", [org])).rows[0].r)).toEqual({ allowed: false });
    expect((await pgError(asUser(member.id, (q) => q("select public.agency_report_create($1, $2::date)", [org, month])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select app.agency_report_numbers($1, now() - interval '1 day', now())", [org]))))).toBeTruthy();
    // without the report's key: refused, whatever else the plan holds
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ agency_reports: false, ad_platforms: true })]));
    try {
      expect((await pgError(report(owner))).hint).toBe("feature:agency_reports");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ agency_reports: true })]));
    }
    // the numbers function is invoker and reads no app table; granted to authenticated only
    const fn = await asAdmin(async (q) =>
      (await q<{ definer: boolean; anon: boolean; auth: boolean; svc: boolean }>(
        `select p.prosecdef as definer, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as svc
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname = 'agency_report_numbers'`)).rows[0]);
    expect(fn).toEqual({ definer: false, anon: false, auth: true, svc: false });
  });
});

describe("a partner's own view (CHN-04, owner (1005) ב)", () => {
  let platformOwner: U, support: U, partnerUser: U, otherPartnerUser: U, stranger: U;
  let partner: { id: string; code: string }, other: { id: string; code: string };

  const home = (u: U) => asUser(u.id, async (q) => (await q<{ r: { code: string; active: boolean; orgs: Record<string, unknown>[] }[] }>("select public.partner_home() as r")).rows[0].r);
  const add = (label: string, email: string | null) =>
    asMfaUser(platformOwner.id, async (q) => (await q<{ r: { id: string; code: string } }>("select public.platform_partner_add($1, 7, $2) as r", [label, email])).rows[0].r);
  const setUser = (u: U, id: string, email: string | null) =>
    asMfaUser(u.id, async (q) => (await q<{ r: boolean }>("select public.platform_partner_set_user($1, $2) as r", [id, email])).rows[0].r);
  const referred = async (label: string, code: string, name: string) => {
    const user = await createUser(label);
    await asAdmin((q) => q("update auth.users set raw_user_meta_data = raw_user_meta_data || $2::jsonb where id = $1", [user.id, JSON.stringify({ signup_partner: code })]));
    return createOrg(user.id, name);
  };

  beforeAll(async () => {
    platformOwner = await createUser("chn4h-owner");
    support = await createUser("chn4h-support");
    partnerUser = await createUser("chn4h-partner");
    otherPartnerUser = await createUser("chn4h-other");
    stranger = await createUser("chn4h-stranger");
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner'), ($2, 'support')", [platformOwner.id, support.id]);
    });
    partner = await add("השותף שלי", null);
    other = await add("שותף אחר", otherPartnerUser.email);
    await referred("chn4h-a", partner.code, "עסק שהגיע דרכי");
    await referred("chn4h-b", other.code, "עסק של שותף אחר");
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1)", [[platformOwner.id, support.id]]));
  });

  it("only the platform owner links an account to a partner; logged without the email", async () => {
    expect((await pgError(setUser(support, partner.id, partnerUser.email))).code).toBe("42501");
    expect((await pgError(asUser(platformOwner.id, (q) => q("select public.platform_partner_set_user($1, $2)", [partner.id, partnerUser.email]))))).toBeTruthy();
    expect((await pgError(setUser(platformOwner, partner.id, "nobody@example.test"))).hint).toBe("partner:user");
    expect((await pgError(setUser(platformOwner, "00000000-0000-0000-0000-000000000000", null))).code).toBe("P0002");
    expect(await home(partnerUser)).toEqual([]);
    expect(await setUser(platformOwner, partner.id, partnerUser.email)).toBe(true);
    const log = await asAdmin(async (q) =>
      (await q<{ details: unknown }>("select details from app.platform_log where action = 'partner.user' and details ->> 'partner_id' = $1", [partner.id])).rows);
    expect(log).toEqual([{ details: { partner_id: partner.id, has_user: true } }]);
    expect(JSON.stringify(log)).not.toContain(partnerUser.email);
  });

  it("the partner sees its own link and businesses with their state, and nothing else", async () => {
    const mine = await home(partnerUser);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ code: partner.code, active: true, trial_extra_days: 7 });
    expect(mine[0].orgs).toHaveLength(1);
    expect(mine[0].orgs[0]).toMatchObject({ name: "עסק שהגיע דרכי", status: "trial", deleted: false, plan_key: "pro", plan_name: expect.any(String) });
    expect(mine[0].orgs[0].trial_ends_at).toEqual(expect.any(String));
    // no id of anything, no staff label, nothing of the other partner
    const text = JSON.stringify(mine);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(text).not.toContain("השותף שלי");
    expect(text).not.toContain(other.code);
    expect(text).not.toContain("עסק של שותף אחר");
    const theirs = await home(otherPartnerUser);
    expect(theirs.map((p) => p.code)).toEqual([other.code]);
    expect(await home(stranger)).toEqual([]);
    // a deleted business keeps its state but loses its name
    const orgId = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.organizations where name = 'עסק שהגיע דרכי'")).rows[0].id);
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [orgId]));
    try {
      expect((await home(partnerUser))[0].orgs[0]).toMatchObject({ name: null, deleted: true });
    } finally {
      await asAdmin((q) => q("update public.organizations set deleted_at = null where id = $1", [orgId]));
    }
    // unlinking takes it away at once
    expect(await setUser(platformOwner, partner.id, "")).toBe(true);
    expect(await home(partnerUser)).toEqual([]);
    await setUser(platformOwner, partner.id, partnerUser.email);
  });

  it("(1023) ב: the account menu's link asks only whether the caller is a linked partner", async () => {
    const yes = (u: U) => asUser(u.id, async (q) => (await q<{ r: boolean }>("select public.is_partner() as r")).rows[0].r);
    expect(await yes(partnerUser)).toBe(true);
    expect(await yes(otherPartnerUser)).toBe(true);
    expect(await yes(stranger)).toBe(false);
    expect((await pgError(asAnon((q) => q("select public.is_partner()")))).code).toBe("42501");
  });

  it("anonymous and the server role are refused", async () => {
    expect((await pgError(asAnon((q) => q("select public.partner_home()")))).code).toBe("42501");
    expect(["42501", "28000"]).toContain((await pgError(asService((q) => q("select public.partner_home()")))).code);
  });
});
