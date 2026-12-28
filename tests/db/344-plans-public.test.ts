import { afterAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asService, asUser, closePool, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

// LND-13 / WEB-01 (owner, 11 November 2026): the landing page's price list calls public.plans_public() with the anon key. It is
// the second function anon may execute (test 01), so this test pins what it is (sql, stable, definer, no argument,
// search_path '', the body by md5), whom it is granted to, what it reads (only public.plans) and what it answers (the public
// fields of available and coming-soon plans only). A change here needs a fresh review.

// md5(prosrc) of the reviewed body (migration 20261006021232_plans_public.sql; 6c246066dbf154393d0f4a05288c67f4)
// RET-02 (migration 20261006021235_review_requests.sql): 021232's body with 'review_requests' added to the closed landing list
// after 'sms'; rechecked: nothing else changed (no new field, table, argument or grant). Reviewed with the body as of 021263 (RVW-97, 13 November 2026).
// BIZ-01 (migration 20261006021237_business_page.sql; f6fe40e4956b37f2ca09bae33678504c before): 021235's body with
// 'public_page' added to the closed landing list after 'business_card'; rechecked: nothing else changed (no new field, table,
// argument or grant). Reviewed with the body as of 021263 (RVW-97, 13 November 2026).
// SUB-01 (migration 20261006021260_recurring_billing_links.sql; a87ed637b1a911cabd027e80bb0f45ac before): 021237's body with
// 'recurring_billing' added to the closed landing list after 'punch_cards'; rechecked: nothing else changed (no new field,
// table, argument or grant). Reviewed with the body as of 021263 (RVW-97, 13 November 2026).
// BIZ-05 (migration 20261006021263_prefill_forms.sql; 7255a66cfb01154adbc975ee13d09421 before): 021260's body with
// 'prefill_links' added to the closed landing list after 'public_page' (the list re-wrapped over its lines); rechecked: nothing
// else changed (no new field, table, argument or grant). Reviewed with the body as of 021263 (RVW-97, 13 November 2026).
// USR-11 / WAB-03 (migration 20261006021281_daily_digest.sql; 9b9d7b44344bc3ac01227bc8dc026648 before): 021263's body with
// 'daily_digest' added to the closed landing list after 'money_waiting' (its own line); rechecked: nothing else changed (no new
// field, table, argument or grant; the grants are re-asserted unchanged: anon and authenticated only).
// QUO-18 reminders (migration 20261006021284_quote_reminders.sql; 27e0dca8bbc00d361135784b1a4b6001 before): 021281's body with
// 'quote_reminders' added to the closed landing list after 'quotes' (owner (384) ב, a built capability of PLAN_CAPABILITIES);
// rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// FLD-11 (migration 20261006021397_validation_rules.sql; 5b88297851fa0fedc55dc486460225a4 before): 021284's body with
// 'validation_rules' added to the closed landing list after 'granular_permissions' (owner (527) ב, a built capability of
// PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon
// and authenticated only).
// FLD-12 (migration 20261006021401_computed_fields.sql; c8aee8bd993f940ad85bccbf83871cf0 before): 021397's body with
// 'computed_fields' added to the closed landing list after 'validation_rules' (owner (527) ב, a built capability of
// PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon
// and authenticated only).
// BRN-01 (migration 20261006021405_branches.sql; 3c9a63846630800ed2359d0f3b1b2252 before): 021401's body with 'branches'
// added to the closed landing list after 'computed_fields' (owner (527) ב, business only; a built capability of
// PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon
// and authenticated only).
// RPT-04 / RPT-05 (migration 20261006021411_report_builder.sql; cb026a6c864b8e83d9bc2e2c7cdddeed before): 021405's body with
// 'custom_reports' and 'dashboards' added to the closed landing list after 'orders' (built capabilities of PLAN_CAPABILITIES);
// rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// APR-01 (migration 20261006021421_approvals.sql; fa6ca283e57af6ef5a3f75428727653a before): 021420's body with 'approvals'
// added to the closed landing list after 'computed_fields' (owner (527) ב, pro and up; a built capability of
// PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon
// and authenticated only).
// CAL-15 (migration 20261006021436_team_booking_pages.sql; 037dcad75a010ad8a7bd49fd4edabe3c before): 021421's body with
// 'booking_team_pages' added to the closed landing list after 'booking_page' (pricing of 13 October 2026, pro and up; a built
// capability of PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants
// re-asserted: anon and authenticated only).
// PRM-03 (migration 20261006021440_custom_roles.sql; c02633c5553ac0c6776bb1ccf024f72e before): 021436's body with
// 'custom_roles' added to the closed landing list after 'goals_per_rep' (pricing of 13 October 2026, pro and up; a built
// capability of PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants
// re-asserted: anon and authenticated only).
// REC-12 (migration 20261006021442_record_shares.sql; 32e88c76cc261c583d9a270da5632aa6 before): 021437's body with
// 'record_sharing' added to the closed landing list after 'custom_roles' (owner (587) ב, pro and up; a built capability of
// PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted:
// anon and authenticated only).
// API-02 (migration 20261006021450_public_api.sql; c870aea627aa15c1a0dd411b30ae4ebb before): 021442's body with
// 'api_access' added to the closed landing list after 'orders' (the API is usable end to end for leads and contacts; a built
// capability of PLAN_CAPABILITIES); rechecked: nothing else changed (no new field, table, argument or grant; the grants
// re-asserted: anon and authenticated only).
// Owner (641) ב (same migration, f91f1ec3580a88c47e14356b90ab4ccd before): 'webhook_intake' added before 'api_access' (the
// incoming lead webhook's own key, built; the old `api` key removed from the plans); rechecked: nothing else changed (no new
// field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// SUB-06 (migration 20261006021526_recurring_auto_charge.sql, owner (780) א; eb55b27ee499839a921614b81993f6de before, 021515's
// body): 'recurring_auto_charge' added after 'recurring_billing' (a built capability of PLAN_CAPABILITIES, pro and up);
// rechecked after the merge with main: 'email_inbound' kept, nothing else changed (no new field, table, argument or grant;
// the grants re-asserted: anon and authenticated only).
// EML-06, owner (810) ב (migration 20261006021561_email_tracking_plan.sql; 6fbf62b95313d64f4af668cd340a978a before, 021526's
// body): 'email_tracking' added after 'email_inbound' (a built capability of PLAN_CAPABILITIES, basic and up); rechecked:
// nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// CHN-03 (migration 20261006021616_accountant_access.sql; 22e600069170aa6098fc1770bbbdb16a before, 021561's body):
// 'accountant_access' added after 'record_sharing' (a built capability of PLAN_CAPABILITIES, basic and up); rechecked:
// nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// EXP-01 (migration 20261006021651_expenses.sql, owner (903) ג; 12e970e9a99657a61d48e7754e9a5899 before, 021616's body):
// 'expenses' added after 'accountant_access' (a built capability of PLAN_CAPABILITIES, off in every plan until the owner
// assigns it); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and
// authenticated only).
// PL-04 (migration 20261006021655_customer_prices.sql; 1ba47c610512f7bf8b374b6e0b5cc32b before, 021651's body):
// 'customer_prices' added after 'discounts' (a built capability of PLAN_CAPABILITIES, off in every plan until the owner
// assigns it); rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted).
// PL-05 (migration 20261006021656_bulk_price_update.sql; 5290044f8ccff7d15e45079663ed3648 before, 021655's body):
// 'bulk_price_update' added after 'customer_prices' (built, off in every plan until the owner assigns it); rechecked:
// nothing else changed (no new field, table, argument or grant; the grants re-asserted).
// DSC-03 (migration 20261006021657_coupons.sql; f43c83e0dc167226043ab1c74ecbedb3 before, 021656's body): 'coupons' added
// after 'bulk_price_update' (built, off in every plan until the owner assigns it); rechecked: nothing else changed.
// Wave 5 merge (lane A after the expenses lane, renumbered 021651-656 to 021655-660): each of the three bodies above is
// the lane's own change on top of 021651's (EXP-01 'expenses' kept); rechecked by diff: only the lane's word added.
// HEB-04 (migration 20261006021666_hebrew_dates.sql; c28d2bfc8fdf8e9bf3cd06c11f44b4ad before, 021657's body):
// 'hebrew_dates' added after 'review_requests' (a built capability of PLAN_CAPABILITIES, off in every plan, owner (902) ב);
// rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// RET-03 (migration 20261006021667_nps_surveys.sql; 41c57ae624074f461296539713c9f975 before, 021666's body): 'nps_surveys'
// added after 'hebrew_dates' (built, off in every plan, owner (902) ב); rechecked: nothing else changed (no new field, table,
// argument or grant; the grants re-asserted: anon and authenticated only).
// RET-04 (migration 20261006021668_referral_links.sql; 71a2d4c1141b24e1e1398b3cb2e7bec5 before, 021667's body):
// 'referral_links' added after 'nps_surveys' (built, off in every plan, owner (902) ב); rechecked: nothing else changed (no
// new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// Wave 5 merge (lane D after lanes A and C, renumbered 021691-695 to 021666-670; lane C does not redefine this function):
// each of the three bodies above is the lane's own change on top of 021657's (EXP-01's and lane A's words kept);
// rechecked by diff: only the lane's word added.
// CMS-01 .. CMS-05 (migration 20261006021675_commissions.sql; 133d862eb4a2101ecf0a80299078b508 before, 021668's body):
// 'commissions' added after 'expenses' (a built capability of PLAN_CAPABILITIES, off in every plan, owner (902) ב); the
// lane wrote it on 021616's body (58415d6783522ab90cc4b617ed4399ec), and the wave 5 merge (lanes B and H after lane D,
// renumbered 021741-744 to 021675-678) rebuilt it on 021668's body; rechecked by diff: only the lane's word added (no new
// field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// PRJ-01 (migration 20261006021679_projects.sql; 12e970e9a99657a61d48e7754e9a5899 before, 021616's body): 'projects' added
// after 'orders' (a built capability of PLAN_CAPABILITIES, off in every plan until the owner assigns it, (902) ב); rechecked:
// nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// PRJ-04 (migration 20261006021683_time_entries.sql; 9a0dcdc1fab61e76a0642cbb0e85517c before, 021679's body): 'time_tracking'
// added after 'projects' (built, off in every plan until assigned); rechecked: nothing else changed (no new field, table,
// argument or grant; the grants re-asserted: anon and authenticated only).
// TKT-01 / TKT-04 (migrations 20261006021688_tickets.sql, then 20261006021691_ticket_replies_knowledge_base.sql;
// 12e970e9a99657a61d48e7754e9a5899 before, 021616's body): 'tickets' and 'knowledge_base' added after 'accountant_access'
// (built capabilities of PLAN_CAPABILITIES, off in every plan, so no plan lists them until the owner turns them on);
// rechecked: nothing else changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// CMP-01 (migration 20261006021696_campaigns.sql; 12e970e9a99657a61d48e7754e9a5899 before, 021616's body): 'campaigns'
// added after 'segments' (a built capability of PLAN_CAPABILITIES, off in every plan); rechecked: nothing else changed (no new
// field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// Wave 5 merge (lanes F, G, I after the commissions lane; renumbered 021701-709 to 021679-687, 021721-728 to 021688-695 and
// 021761-767 to 021696-702): each lane wrote its words on 021616's body; the merge rebuilt 021679 on 021675's body, then each
// later body on the one before it (021683, 021688, 021691, 021696), so every earlier word is kept; 'tickets' and
// 'knowledge_base' now follow 'commissions'. Rechecked by a diff of each pair of bodies: only the lane's words added (no new
// field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// Owner (967) (migration 20261006021851_wave5_plan_keys.sql; 0e792dfdbef4547c8317d36d3ae62d04 before, 021696's body): the
// closed landing list re-ordered to PLAN_CAPABILITIES with 'quote_alternatives', 'group_balance', 'order_delivery',
// 'stage_checklists', 'call_scripts', 'forecast_categories', 'customer_portal', 'booking_waitlist', 'cancellation_policy' and
// 'group_classes' added (the keys are now held by plans); rechecked by diff: only the list changed (no new field, table,
// argument or grant; the grants re-asserted: anon and authenticated only).
// Owner (999) א (migration 20261006021925_shared_inbox_source_plans.sql; 84c2370c990b06964639eec1dcbac382 before, 021851's
// body): 'shared_inbox' added after 'email_inbound' (now a built capability held by basic and up); rechecked by diff: only the
// list changed (no new field, table, argument or grant; the grants re-asserted: anon and authenticated only).
// Owner (1014) ב (migration 20261006021929_agency_reports_plan.sql; 6584bfe87684df624c3d519410cc34ad before, 021925's body;
// the lane pinned de07f358… on 021851's body, re-pinned at the merge because 021925 now runs first): 'agency_reports' added to
// the closed landing list after 'group_classes' (the key is now held by pro and business), 021925's 'shared_inbox' kept;
// rechecked by diff: only the list changed (no new field, table, argument or grant; the grants re-asserted: anon and
// authenticated only).
const REVIEWED_BODY_MD5 = "ff983549e9fa821ddc6cf789a10fa235";

type PublicPlan = Record<string, unknown> & { key: string; availability: string; limits: Record<string, unknown>; features: string[] };

const PLAN_FIELDS = ["availability", "features", "key", "limits", "name", "position", "price_annual_agorot", "price_monthly_agorot", "price_unit"];
const LIMIT_FIELDS = new Set(["max_records", "max_users", "storage_gb"]);

class Rollback extends Error {
  constructor(readonly value: unknown) {
    super("rollback");
  }
}

/** Arranges plan rows as the superuser, calls the function as anon, and rolls everything back. */
async function anonAfter(arrange: (q: Query) => Promise<void>): Promise<PublicPlan[]> {
  try {
    await asAdmin(async (q) => {
      await arrange(q);
      await q("select set_config('request.jwt.claims', '', true)");
      await q("set local role anon");
      const value = (await q<{ plans: PublicPlan[] }>("select public.plans_public() as plans")).rows[0].plans;
      throw new Rollback(value);
    });
  } catch (error) {
    if (error instanceof Rollback) return error.value as PublicPlan[];
    throw error;
  }
  throw new Error("unreachable");
}

describe("public price list (LND-13)", () => {
  it("anon and authenticated get it; the service role and PUBLIC do not", async () => {
    const anon = (await asAnon((q) => q<{ plans: PublicPlan[] }>("select public.plans_public() as plans"))).rows[0].plans;
    expect(Array.isArray(anon)).toBe(true);
    expect(anon.length).toBeGreaterThan(0);
    const user = await createUser("plans-public");
    const signedIn = (await asUser(user.id, (q) => q<{ plans: PublicPlan[] }>("select public.plans_public() as plans"))).rows[0].plans;
    expect(signedIn).toEqual(anon);
    expect((await pgError(asService((q) => q("select public.plans_public()")))).code).toBe("42501");

    const rows = await asAdmin(async (q) =>
      (
        await q<{ role: string; can: boolean }>(`
          select r.rolname as role, has_function_privilege(r.oid, 'public.plans_public()'::regprocedure, 'execute') as can
          from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by 1`)
      ).rows,
    );
    expect(rows).toEqual([
      { role: "anon", can: true },
      { role: "authenticated", can: true },
      { role: "service_role", can: false },
    ]);
    const acl = await asAdmin(async (q) =>
      (
        await q<{ grantee: string }>(`
          select coalesce(nullif(a.grantee::regrole::text, '-'), 'PUBLIC') as grantee
          from pg_proc p, aclexplode(p.proacl) a
          where p.oid = 'public.plans_public()'::regprocedure and a.privilege_type = 'EXECUTE'
          order by 1`)
      ).rows.map((r) => r.grantee),
    );
    // the owner keeps its own grant; PUBLIC and the service role have none
    expect(acl.filter((g) => g !== "postgres")).toEqual(["anon", "authenticated"]);
  });

  it("is sql, stable, definer, no arguments, search_path '', returns jsonb, with the reviewed body", async () => {
    const [fn] = await asAdmin(async (q) =>
      (
        await q<{ md5: string; lang: string; volatile: string; definer: boolean; nargs: number; rettype: string; config: string[] | null }>(`
          select md5(p.prosrc) as md5, l.lanname as lang, p.provolatile as volatile, p.prosecdef as definer,
                 p.pronargs as nargs, p.prorettype::regtype::text as rettype, p.proconfig as config
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace join pg_language l on l.oid = p.prolang
          where n.nspname = 'public' and p.proname = 'plans_public'`)
      ).rows,
    );
    expect(fn).toEqual({ md5: REVIEWED_BODY_MD5, lang: "sql", volatile: "s", definer: true, nargs: 0, rettype: "jsonb", config: ['search_path=""'] });
  });

  it("reads public.plans and nothing else", async () => {
    const deps = await asAdmin(async (q) =>
      (
        await q<{ dep: string }>(`
          select distinct case when d.refclassid = 'pg_class'::regclass then d.refobjid::regclass::text
                               else d.refobjid::regprocedure::text end as dep
          from pg_depend d
          where d.objid = 'public.plans_public()'::regprocedure and d.deptype = 'n'
            and d.refclassid in ('pg_class'::regclass, 'pg_proc'::regclass)
          order by 1`)
      ).rows.map((r) => r.dep),
    );
    // sql bodies are not tracked in pg_depend: check the text names no other relation or schema-qualified function
    expect(deps.filter((d) => d !== "plans")).toEqual([]);
    const body = await asAdmin(async (q) => (await q<{ src: string }>("select prosrc as src from pg_proc where oid = 'public.plans_public()'::regprocedure")).rows[0].src);
    expect([...body.matchAll(/\b(public|app|auth|storage)\.(\w+)/g)].map((m) => `${m[1]}.${m[2]}`)).toEqual(["public.plans"]);
  });

  it("answers the available and coming-soon plans only, in position order, with only the public fields", async () => {
    const plans = await anonAfter(async () => undefined);
    const all = await asAdmin(async (q) =>
      (await q<{ key: string; availability: string }>("select key, availability from public.plans order by position, key")).rows,
    );
    expect(plans.map((p) => p.key)).toEqual(all.filter((p) => p.availability !== "hidden").map((p) => p.key));
    expect(plans.some((p) => p.key === "free")).toBe(false);
    expect(plans.find((p) => p.key === "business")?.availability).toBe("coming_soon");
    for (const plan of plans) {
      expect(Object.keys(plan).sort()).toEqual(PLAN_FIELDS);
      expect(Object.keys(plan.limits).every((k) => LIMIT_FIELDS.has(k)), plan.key).toBe(true);
      expect(plan.features.every((f) => typeof f === "string")).toBe(true);
    }
    const personal = plans.find((p) => p.key === "personal");
    expect(personal).toMatchObject({ name: "אישית", price_monthly_agorot: 7900, price_annual_agorot: 6900, price_unit: "org", availability: "available" });
    expect(personal?.limits).toEqual({ max_users: 2, max_records: 10000, storage_gb: 2 });
  });

  it("names only listed flags that are on, in the list's order, and only the three quota lines, whatever else the plan holds", async () => {
    const plans = await anonAfter(async (q) => {
      // sms after quotes in the closed list; api and sso are not built, consents and internal_flag are not capabilities
      await q(
        `update public.plans
            set features = '{"sms": true, "quotes": true, "orders": false, "internal_flag": true, "consents": true, "api": true, "sso": null, "products": "true"}'::jsonb,
                limits = '{"max_users": 3, "max_records": null, "storage_gb": "lots", "ai_credits_per_month": 9, "max_pdf_per_month": 1}'::jsonb
          where key = 'personal'`,
      );
      await q("update public.plans set availability = 'hidden' where key = 'basic'");
      await q("update public.plans set availability = 'coming_soon' where key = 'free'");
      await q("update public.plans set features = '[]'::jsonb, limits = 'null'::jsonb where key = 'pro'");
    });
    const personal = plans.find((p) => p.key === "personal");
    expect(personal?.features).toEqual(["quotes", "sms"]);
    // a text value is not a quota; null (no cap) is kept
    expect(personal?.limits).toEqual({ max_users: 3, max_records: null });
    expect(plans.some((p) => p.key === "basic")).toBe(false);
    expect(plans.find((p) => p.key === "free")?.availability).toBe("coming_soon");
    expect(plans.find((p) => p.key === "pro")).toMatchObject({ features: [], limits: {} });
  });

  it("answers an empty list when no plan is shown", async () => {
    expect(await anonAfter(async (q) => void (await q("update public.plans set availability = 'hidden'")))).toEqual([]);
  });

  it("anon still cannot read the plans table itself", async () => {
    expect((await pgError(asAnon((q) => q("select * from public.plans")))).code).toBe("42501");
  });
});
