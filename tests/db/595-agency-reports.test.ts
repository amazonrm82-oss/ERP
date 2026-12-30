import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Row = { campaign: string | null; leads: number };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const MD5_SQL = `md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid))`;

// CHN-02 (hard rule 5's pattern, as ADS-06): the one service_role function of the monthly report page and what it answers.
// A change to any of these needs a fresh independent review: numbers and marketing labels only, never a name, an id, an email
// or a phone; a link only for an APPROVED report.
const REVIEWED_MD5: Record<string, string> = {
  "public.agency_report_public": "5daf9d13b1922a458a35d6d830eb9bbc",
  "app.agency_report_answer": "5cfa8710286a192b66be3830762fea05",
  "app.agency_report_usable": "8a362e4ef0d93742c808da14196976ab",
  // owner (1000) ב (migration 021927): the store without the ad_platforms check; reviewed again
  "app.agency_report_store": "9170c6af459fe2e468f2b6a37915fdbf",
};

/**
 * CHN-02: an owner or admin makes a monthly report (a stored snapshot of ADS-04's numbers for one month); an owner or admin
 * approves it, and only then does it get a secret link. The page answers the business's display fields, the month, the period
 * and the stored numbers: no ids, no lead, no person, nothing of another business.
 */
describe("the monthly report to a client (CHN-02)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let month: string;

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const setKeys = (orgId: string, agency: boolean, ads = true) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify({ ad_platforms: ads, agency_reports: agency })]),
    );
  const create = (u: U, orgId = org, m = month) =>
    run(u, async (q) => (await q<{ r: string }>("select public.agency_report_create($1, $2::date) as r", [orgId, m])).rows[0].r);
  const approve = (u: U, id: string, orgId = org, days = 90) =>
    run(u, async (q) => (await q<{ r: { token: string; id: string } }>("select public.agency_report_approve($1, $2, $3) as r", [orgId, id, days])).rows[0].r);
  const list = (u: U, orgId = org) => run(u, async (q) => (await q<{ r: Answer[] }>("select public.agency_reports_list($1) as r", [orgId])).rows[0].r);
  const discard = (u: U, id: string, orgId = org) =>
    run(u, async (q) => (await q<{ r: boolean }>("select public.agency_report_discard($1, $2) as r", [orgId, id])).rows[0].r);
  const revoke = (u: U, id: string, orgId = org) =>
    run(u, async (q) => (await q<{ r: boolean }>("select public.agency_report_revoke($1, $2) as r", [orgId, id])).rows[0].r);
  const preview = (u: U, id: string, orgId = org) =>
    run(u, async (q) => (await q<{ r: Answer }>("select public.agency_report_preview($1, $2) as r", [orgId, id])).rows[0].r);
  const page = (token: string, ip: string | null = null) =>
    asService(async (q) => (await q<{ p: Answer }>("select public.agency_report_public($1, $2) as p", [token, ip])).rows[0].p);
  const lead = (orgId: string, who: U, campaign: string, ad: string) =>
    insertLead(who.id, orgId, { full_name: "ישראלה כהן", email: "israela@example.com", phone: "050-1234567", campaign, utm: { utm_campaign: campaign, utm_content: ad } });

  beforeAll(async () => {
    owner = await createUser("agr-owner");
    org = await createOrg(owner.id, "סוכנות הדוח");
    admin = await addMember(org, owner.id, "admin", "agr-admin");
    member = await addMember(org, owner.id, "member", "agr-member");
    viewer = await addMember(org, owner.id, "viewer", "agr-viewer");
    outsider = await createUser("agr-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setKeys(org, true);
    await setKeys(otherOrg, true);
    month = await asAdmin(async (q) => (await q<{ m: string }>("select to_char(date_trunc('month', now() at time zone 'Asia/Jerusalem'), 'YYYY-MM-DD') as m")).rows[0].m);
    await lead(org, owner, "חורף", "מודעה א");
    await lead(org, owner, "חורף", "מודעה ב");
    await lead(org, owner, "קיץ", "מודעה ג");
    await lead(otherOrg, outsider, "סוד של עסק אחר", "מודעה סודית");
  });

  it("only the reviewed functions answer the page, and only the server role may call it", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5_SQL} as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('public', 'app') and p.proname like 'agency_report%' order by 1`,
          )
        ).rows,
    );
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    for (const [name, md5] of Object.entries(REVIEWED_MD5)) expect(by[name]?.md5, name).toBe(md5);
    expect(by["public.agency_report_public"]).toMatchObject({ anon: false, authenticated: false, service: true });
    for (const name of [
      "public.agency_report_create", "public.agency_report_approve", "public.agency_report_discard", "public.agency_report_revoke",
      "public.agency_reports_list", "public.agency_report_preview",
    ]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: true });
    }
    // the store is reachable by authenticated only for the invoker wrapper (schema app is not in the API)
    expect(by["app.agency_report_store"]).toMatchObject({ anon: false, authenticated: true, service: false });
    // owner (1000) ב: the numbers are read under the caller's rights (invoker), for the invoker wrapper only
    expect(by["app.agency_report_numbers"]).toMatchObject({ anon: false, authenticated: true, service: false });
    for (const name of ["app.agency_report_answer", "app.agency_report_usable", "app.agency_report_sender", "app.agency_report_month_ok", "app.agency_report_max"]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: false, service: false });
    }
    expect((await pgError(asAnon((q) => q("select public.agency_report_public($1, null)", ["x".repeat(64)])))).code).toBe("42501");
    // owner (1014) ב: pro and business only; off in the fallback
    const keys = await asAdmin(async (q) =>
      (await q<{ k: string; v: unknown }>("select p.key as k, p.features -> 'agency_reports' as v from public.plans p order by 1")).rows);
    for (const k of keys) expect(k.v, k.k).toBe(k.k === "pro" || k.k === "business");
    expect(await asAdmin(async (q) => (await q<{ v: unknown }>("select app.plan_key_defaults() -> 'features' -> 'agency_reports' as v")).rows[0].v)).toBe(false);
  });

  it("a draft has no link; once approved, the page shows the stored numbers only, nothing of another business", async () => {
    const id = await create(owner);
    const draft = (await list(owner)).find((r) => r.id === id)!;
    expect(draft).toMatchObject({ status: "draft", month, usable: false, reason: null, costs: true });
    const stored = await asAdmin(async (q) => (await q<{ token_hash: string | null }>("select token_hash from app.agency_reports where id = $1", [id])).rows[0]);
    expect(stored.token_hash).toBeNull();
    // the app's preview, in the page's shape plus the status
    const pv = await preview(admin, id);
    expect(pv).toMatchObject({ status: "draft", month, approved_on: null, expires_on: null });
    expect((pv.totals as Row).leads).toBe(3);

    const made = await approve(admin, id);
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const after = await asAdmin(async (q) =>
      (await q<{ token_hash: string; status: string; approved_by: string }>("select token_hash, status, approved_by from app.agency_reports where id = $1", [id])).rows[0]);
    expect(after).toMatchObject({ token_hash: sha256(made.token), status: "approved", approved_by: admin.id });
    // twice: no
    expect((await pgError(approve(owner, id))).hint).toBe("agency_report:not_draft");
    // audited without the token or its hash
    const audit = await asAdmin(async (q) => (await q<{ changes: { report: string } }>("select changes from public.audit_log where entity_id = $1 and action = 'agency_report' order by id", [id])).rows);
    expect(audit.map((a) => a.changes.report)).toEqual(["created", "approved"]);
    expect(JSON.stringify(audit)).not.toContain(made.token);
    expect(JSON.stringify(audit)).not.toContain(after.token_hash);

    const p = await page(made.token, "a".repeat(64));
    expect(Object.keys(p).sort()).toEqual([
      "ads", "approved_on", "brand", "built_with", "business", "campaigns", "costs_shown", "currency", "expires_on", "month", "period", "platforms",
      "taken_on", "totals",
    ]);
    expect(p.business).toEqual({ display_name: "סוכנות הדוח" });
    expect(p.month).toBe(month);
    expect((p.period as { from: string }).from).toBe(month);
    expect(p.costs_shown).toBe(true);
    expect(p.totals).toEqual({ leads: 3, relevant: 0, deals: 0, revenue: 0, cost: 0, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null });
    expect((p.campaigns as Row[]).map((c) => c.campaign).sort()).toEqual(["חורף", "קיץ"]);
    const text = JSON.stringify(p);
    expect(text).not.toMatch(UUID);
    expect(text).not.toContain("ישראלה");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("050");
    expect(text).not.toContain("סוד");
    // a snapshot: later leads never change it
    await lead(org, owner, "חורף", "מודעה א");
    expect(((await page(made.token)).totals as Row).leads).toBe(3);
    expect(await revoke(owner, id)).toBe(true);
    expect(await revoke(owner, id)).toBe(false);
    expect((await pgError(page(made.token))).code).toBe("P0002");
    expect((await list(owner)).find((r) => r.id === id)).toMatchObject({ status: "approved", revoked: true, usable: false, reason: "revoked" });
  });

  it("the store keeps only numbers and labels, whatever it is handed", async () => {
    const forged = {
      allowed: true,
      secret: "x",
      totals: { leads: 1, relevant: "7", deals: -2, revenue: 1.5 },
      by_campaign: [{ campaign: "שורה\nשנייה", leads: 1, relevant: 0, deals: 0, revenue: 0, lead_id: "00000000-0000-0000-0000-000000000000", email: "a@b.c" }],
      by_ad: [{ campaign: null, ad: { nested: true }, leads: 1, relevant: 0, deals: 0, revenue: 0, phone: "0501234567" }],
      by_platform: [{ platform: "evil", leads: 1 }],
    };
    const id = await run(owner, async (q) =>
      (await q<{ r: string }>("select app.agency_report_store($1, $2::date, $3::jsonb) as r", [org, month, JSON.stringify(forged)])).rows[0].r);
    const p = await preview(owner, id);
    expect(p.campaigns).toEqual([
      { campaign: "שורה שנייה", leads: 1, relevant: 0, deals: 0, revenue: 0, cost: null, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null },
    ]);
    expect(p.ads).toEqual([{ campaign: null, ad: null, leads: 1, relevant: 0, deals: 0, revenue: 0 }]);
    expect(p.platforms).toEqual([]);
    expect(JSON.stringify(p)).not.toMatch(/secret|lead_id|email|phone/);
    // a member cannot reach the store either
    expect((await pgError(run(member, (q) => q("select app.agency_report_store($1, $2::date, $3::jsonb)", [org, month, JSON.stringify(forged)])))).code).toBe("42501");
    expect(await discard(owner, id)).toBe(true);
  });

  it("nobody but an owner or admin of the business makes, approves, lists, previews or turns off a report", async () => {
    for (const u of [member, viewer, outsider]) {
      expect((await pgError(create(u))).code, u.email).toBe("42501");
      expect((await pgError(list(u))).code, u.email).toBe("42501");
    }
    expect((await pgError(asService((q) => q("select public.agency_report_create($1, $2::date)", [org, month])))).code).toBe("42501");
    const id = await create(owner);
    for (const u of [member, viewer]) {
      expect((await pgError(approve(u, id))).code, u.email).toBe("42501");
      expect((await pgError(preview(u, id))).code, u.email).toBe("42501");
      expect((await pgError(discard(u, id))).code, u.email).toBe("42501");
    }
    // the outsider naming its own business with this business's report reaches nothing
    expect((await pgError(approve(outsider, id, otherOrg))).code).toBe("P0002");
    expect((await pgError(preview(outsider, id, otherOrg))).code).toBe("P0002");
    expect(await discard(outsider, id, otherOrg)).toBe(false);
    // the outsider's own report never reaches this business's list
    const theirs = await create(outsider, otherOrg);
    expect((await list(owner)).map((r) => r.id)).not.toContain(theirs);
    const theirLink = await approve(outsider, theirs, otherOrg);
    expect(JSON.stringify(await page(theirLink.token))).not.toContain("חורף");
    // a discarded draft is gone from the list and never approved
    expect(await discard(owner, id)).toBe(true);
    expect(await discard(owner, id)).toBe(false);
    expect((await list(owner)).map((r) => r.id)).not.toContain(id);
    expect((await pgError(approve(owner, id))).hint).toBe("agency_report:not_draft");
  });

  it("the keys, the month, the lifetime and the cap", async () => {
    await setKeys(org, false);
    try {
      expect((await pgError(create(owner))).hint).toBe("feature:agency_reports");
    } finally {
      await setKeys(org, true);
    }
    // owner (1000) ב: the report's own key only; without ad platforms it is made from the business's own numbers
    await setKeys(org, true, false);
    try {
      const own = await create(owner);
      expect(((await preview(owner, own)).totals as Row).leads).toBeGreaterThan(0);
      await discard(owner, own);
    } finally {
      await setKeys(org, true);
    }
    // a month not yet begun, a day that is not the first, and too far back
    const next = await asAdmin(async (q) => (await q<{ m: string }>("select to_char(($1::date + interval '1 month')::date, 'YYYY-MM-DD') as m", [month])).rows[0].m);
    expect((await pgError(create(owner, org, next))).hint).toBe("agency_report:month");
    expect((await pgError(create(owner, org, month.replace(/-01$/, "-02")))).hint).toBe("agency_report:month");
    const old = await asAdmin(async (q) => (await q<{ m: string }>("select to_char(($1::date - interval '37 months')::date, 'YYYY-MM-DD') as m", [month])).rows[0].m);
    expect((await pgError(create(owner, org, old))).hint).toBe("agency_report:month");
    // a past month: the whole month
    const last = await asAdmin(async (q) => (await q<{ m: string; e: string }>("select to_char(($1::date - interval '1 month')::date, 'YYYY-MM-DD') as m, to_char(($1::date - 1), 'YYYY-MM-DD') as e", [month])).rows[0]);
    const past = await create(owner, org, last.m);
    expect((await list(owner)).find((r) => r.id === past)).toMatchObject({ period_from: last.m, period_to: last.e });
    expect((await pgError(approve(owner, past, org, 45))).hint).toBe("ad_report_link:days");
    // a read-only business makes and approves nothing
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect((await pgError(create(owner))).hint).toBe("org:read_only");
      expect((await pgError(approve(owner, past))).hint).toBe("org:read_only");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    // at most 20 live reports
    const live = (await list(owner)).filter((r) => r.status === "draft" || r.usable === true).length;
    const made: string[] = [];
    for (let i = live; i < 20; i += 1) made.push(await create(owner));
    expect((await pgError(create(owner))).hint).toBe("agency_report:max");
    for (const id of [past, ...made]) await discard(owner, id);
  });

  it("a snapshot without costs answers no cost key", async () => {
    const plain = await run(owner, async (q) =>
      (await q<{ r: string }>("select app.agency_report_store($1, $2::date, $3::jsonb) as r", [org, month, JSON.stringify({ allowed: true, totals: { leads: 1, cost: 5 } })])).rows[0].r);
    // as if made by someone who may not see costs (the store keeps the cost keys only with app.can_view_costs)
    await asAdmin((q) =>
      q("update app.agency_reports set costs = false, snapshot = jsonb_set(snapshot, '{totals}', jsonb_build_object('leads', 1, 'relevant', 0, 'deals', 0, 'revenue', 0)) where id = $1", [plain]));
    const link = await approve(owner, plain);
    const p = await page(link.token);
    expect(p.costs_shown).toBeUndefined();
    expect(p.totals).toEqual({ leads: 1, relevant: 0, deals: 0, revenue: 0 });
    await revoke(owner, plain);
  });

  it("not found once expired, without the key or with the public pages closed; 120 views per report and 60 per sender", async () => {
    const id = await create(owner);
    const made = await approve(owner, id);
    const notFound = async () => expect((await pgError(page(made.token))).code).toBe("P0002");
    await setKeys(org, false);
    await notFound();
    expect((await list(owner)).find((r) => r.id === id)).toMatchObject({ usable: false, reason: "feature_off" });
    await setKeys(org, true);
    await page(made.token);
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    try {
      await notFound();
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    await asAdmin((q) => q("update app.agency_reports set expires_at = now() - interval '1 second' where id = $1", [id]));
    await notFound();
    expect((await list(owner)).find((r) => r.id === id)).toMatchObject({ usable: false, reason: "expired" });
    await asAdmin((q) => q("update app.agency_reports set expires_at = now() + interval '1 day' where id = $1", [id]));

    const sender = "b".repeat(64);
    for (let i = 0; i < 60; i += 1) expect((await page(made.token, sender)).rate_limited, `view ${i}`).toBeUndefined();
    expect(await page(made.token, sender)).toEqual({ rate_limited: true });
    // another sender, and one more after the link's window, must not share the full sender's bucket of this report
    // (1,024 buckets keyed by the random report id, so a fixed hash would collide about once in 1,024 runs)
    const bucketOf = (h: string) =>
      asAdmin(async (q) =>
        (await q<{ b: number }>("select (((hashtextextended(app.agency_report_sender($1, $2), 0) % 1024) + 1024) % 1024)::int as b", [id, h])).rows[0].b,
      );
    const fullBucket = await bucketOf(sender);
    const apart = async (label: string) => {
      let h = label.repeat(64);
      for (let i = 0; (await bucketOf(h)) === fullBucket; i++) h = createHash("sha256").update(`agency-${label}-${i}`).digest("hex");
      return h;
    };
    const later = await apart("d");
    expect((await page(made.token, await apart("c"))).rate_limited).toBeUndefined();
    await asAdmin((q) => q("update app.agency_reports set window_count = 120, window_started_at = now() where id = $1", [id]));
    expect(await page(made.token, "d".repeat(64))).toEqual({ rate_limited: true });
    await asAdmin((q) => q("update app.agency_reports set window_started_at = now() - interval '11 minutes' where id = $1", [id]));
    expect((await page(made.token, later)).rate_limited).toBeUndefined();
    const stored = await asAdmin(async (q) => (await q<{ t: string }>("select string_agg(row_to_json(c)::text, '') as t from app.agency_report_view_counts c")).rows[0].t);
    expect(stored).not.toContain(sender);
    expect((await pgError(page("y".repeat(64)))).code).toBe("P0002");
    expect((await pgError(page("short"))).code).toBe("P0002");
    await revoke(owner, id);
  });
});
