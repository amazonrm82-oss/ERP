import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Row = { campaign: string | null; leads: number; relevant: number; deals: number; revenue: number; ad?: string | null; platform?: string };

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const MD5_SQL = `md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid))`;

// ADS-06 (owner (790) א, hard rule 5's pattern): the one service_role function of the shared report page. A change to it
// needs a fresh independent review: numbers and marketing labels only, never a name, an id, an email or a phone.
// Review of 3ff28793: the snapshot (what the page shows) and the label rule are pinned too; changed there: campaigns and ads
// ordered by the numbers the snapshot keeps (never by cost), and labels lose invisible / direction / format characters.
// Owner's answers 797-800 (migration 021542): labels cut to 80; the costs kept only when the maker may see costs (judged in the
// store), on the totals and per campaign; the answer says `costs_shown` and carries the cost keys only then.
const REVIEWED_MD5: Record<string, string> = {
  // 021542: rechecked that the answer adds only `costs_shown` and the snapshot's own keys (the cost keys only when stored);
  // `costs_shown` is answered only for a snapshot with costs, so one without answers exactly 021541's shape (deployed page)
  "public.ad_report_public": "733501bd5857cae5674290f1ec6d3ab7",
  // 021546 (804 ב): rechecked that the platforms carry the cost keys only with the costs switch, that a platform without
  // leads is kept only with the costs, and that the order still never reads a cost (021542's pin was 70975c8a…)
  "app.ad_report_snapshot": "8b6aa1e4626f8fdec182bdffce936bb8",
  // 021542: rechecked the cut at 80 after the characters are removed
  "app.ad_report_label": "8aea4fb8b749734f67c567d0594f4d4c",
  // 021542: the costs judged by app.can_view_costs for the maker, never by the report it is handed; the lifetime 30/90/365
  "app.ad_report_link_store": "839e4882f044fe64efd6516c52eea91b",
  // 021546 (805 ב): adds `cost_per_relevant`, rebuilt like the other amounts; still {} without the costs (021542's pin was 85a8caa7…)
  "app.ad_report_cost_keys": "e663afd3ffa7ea35cbe41d8869950144",
  // 021546 (804 ב): the report's platform rows carry the platform's pulled spend; rechecked that spend is read only with
  // app.can_view_costs (spend_rows is empty otherwise), never per ad, and only of the business
  "public.report_ad_performance": "512c67bc3bed07acb29337d038359e43",
  "app.ad_report_amount": "84c007714d15befa8d0d3d06daf70aaa",
  "app.ad_report_roi": "6171e78f77e3d84167fb1e4f03a2a6ca",
};

/**
 * ADS-06: an owner or admin shares a stored snapshot of the lead quality report (ADS-04) through a secret link. The page
 * (public.ad_report_public, service_role only) answers the business's display fields, the period and the stored numbers: no
 * ids, no lead, no person, nothing of another business.
 */
describe("the shared lead quality report (ADS-06)", () => {
  let owner: U, admin: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;

  const run = <T,>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const setKey = (orgId: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify({ ad_platforms: on, custom_roles: true })]),
    );
  const PERIOD = "now() - interval '30 days', now() + interval '1 day'";
  const create = (u: U, orgId = org, days?: number) =>
    run(u, async (q) =>
      days === undefined
        ? (await q<{ r: { token: string; id: string; expires_at: string } }>(`select public.ad_report_link_create($1, ${PERIOD}) as r`, [orgId])).rows[0].r
        : (await q<{ r: { token: string; id: string; expires_at: string } }>(`select public.ad_report_link_create($1, ${PERIOD}, $2) as r`, [orgId, days])).rows[0].r,
    );
  const list = (u: U, orgId = org) => run(u, async (q) => (await q<{ r: Answer[] }>("select public.ad_report_links_list($1) as r", [orgId])).rows[0].r);
  const revoke = (u: U, link: string, orgId = org) =>
    run(u, async (q) => (await q<{ r: boolean }>("select public.ad_report_link_revoke($1, $2) as r", [orgId, link])).rows[0].r);
  const page = (token: string, ip: string | null = null) =>
    asService(async (q) => (await q<{ p: Answer }>("select public.ad_report_public($1, $2) as p", [token, ip])).rows[0].p);
  const lead = (orgId: string, who: U, campaign: string, ad: string, extra: Record<string, unknown> = {}) =>
    insertLead(who.id, orgId, {
      full_name: "ישראלה כהן",
      email: "israela@example.com",
      phone: "050-1234567",
      campaign,
      utm: { utm_campaign: campaign, utm_content: ad },
      ...extra,
    });

  beforeAll(async () => {
    owner = await createUser("adr-owner");
    org = await createOrg(owner.id, "עסק הדוח");
    admin = await addMember(org, owner.id, "admin", "adr-admin");
    member = await addMember(org, owner.id, "member", "adr-member");
    viewer = await addMember(org, owner.id, "viewer", "adr-viewer");
    outsider = await createUser("adr-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setKey(org, true);
    await setKey(otherOrg, true);
    await lead(org, owner, "חורף", "מודעה א");
    await lead(org, owner, "חורף", "מודעה ב");
    await lead(org, owner, "קיץ", "מודעה ג");
    await lead(otherOrg, outsider, "סוד של עסק אחר", "מודעה סודית");
  });

  it("only the reviewed function answers the page, and only the server role may call it", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5_SQL} as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname in ('public', 'app') and p.proname like 'ad_report%' order by 1`,
          )
        ).rows,
    );
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(by["public.ad_report_public"]).toMatchObject({ md5: REVIEWED_MD5["public.ad_report_public"], anon: false, authenticated: false, service: true });
    expect(by["app.ad_report_snapshot"].md5).toBe(REVIEWED_MD5["app.ad_report_snapshot"]);
    for (const name of ["app.ad_report_label", "app.ad_report_link_store", "app.ad_report_cost_keys", "app.ad_report_amount", "app.ad_report_roi"]) {
      expect(by[name].md5, name).toBe(REVIEWED_MD5[name]);
    }
    const reportMd5 = await asAdmin(async (q) =>
      (await q<{ md5: string }>(`select ${MD5_SQL} as md5 from pg_proc p where p.oid = 'public.report_ad_performance(uuid, timestamptz, timestamptz)'::regprocedure`)).rows[0].md5);
    expect(reportMd5).toBe(REVIEWED_MD5["public.report_ad_performance"]);
    for (const name of ["public.ad_report_link_create", "public.ad_report_link_revoke", "public.ad_report_links_list"]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: true });
    }
    // the store is reachable by authenticated only for the invoker wrapper (schema app is not in the API)
    expect(by["app.ad_report_link_store"]).toMatchObject({ anon: false, authenticated: true, service: false });
    for (const name of [
      "app.ad_report_snapshot", "app.ad_report_link_usable", "app.ad_report_link_sender", "app.ad_report_label", "app.ad_report_number",
      "app.ad_report_amount", "app.ad_report_roi", "app.ad_report_cost_keys", "app.ad_report_link_days_ok",
    ]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: false, service: false });
    }
    expect((await pgError(asAnon((q) => q("select public.ad_report_public($1, null)", ["x".repeat(64)])))).code).toBe("42501");
    // ADS-06 (accepted, kept as is): app.ad_report_link_days() stays with no grants, and only the retired 021542 store
    // still calls it; a live function that reads it again must use app.ad_report_link_days_ok instead
    expect(by["app.ad_report_link_days"]).toMatchObject({ anon: false, authenticated: false, service: false });
    const callers = await asAdmin(async (q) =>
      (
        await q<{ name: string }>(
          `select n.nspname || '.' || p.proname as name
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'app') and p.prosrc like '%ad_report_link_days()%' order by 1`,
        )
      ).rows.map((r) => r.name),
    );
    expect(callers).toEqual(["app.ad_report_link_store_021542_retired"]);
  });

  it("an owner or admin makes a link; the page shows the stored numbers only, nothing else and nothing of another business", async () => {
    const made = await create(owner);
    expect(made.token).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const stored = await asAdmin(
      async (q) => (await q<{ token_hash: string; snapshot: unknown; expires_at: Date }>("select token_hash, snapshot, expires_at from app.ad_report_links where id = $1", [made.id])).rows[0],
    );
    expect(stored.token_hash).toBe(sha256(made.token));
    // 90 days
    const days = (stored.expires_at.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(89.9);
    expect(days).toBeLessThan(90.1);
    // audited without the token or its hash
    const audit = await asAdmin(async (q) => (await q<{ changes: unknown }>("select changes from public.audit_log where entity_id = $1 and action = 'ad_report_link'", [made.id])).rows);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(made.token);
    expect(JSON.stringify(audit)).not.toContain(stored.token_hash);

    const p = await page(made.token, "a".repeat(64));
    expect(Object.keys(p).sort()).toEqual([
      "ads", "brand", "built_with", "business", "campaigns", "costs_shown", "currency", "expires_on", "period", "platforms", "taken_on", "totals",
    ]);
    expect(p.business).toEqual({ display_name: "עסק הדוח" });
    // (798) ב: the owner may see costs, so the snapshot keeps them (none pulled yet: 0, and no ratio)
    expect(p.costs_shown).toBe(true);
    expect(p.totals).toEqual({ leads: 3, relevant: 0, deals: 0, revenue: 0, cost: 0, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null });
    const campaigns = p.campaigns as Row[];
    expect(campaigns.map((c) => c.campaign).sort()).toEqual(["חורף", "קיץ"]);
    for (const c of campaigns) {
      expect(Object.keys(c).sort()).toEqual(["campaign", "cost", "cost_per_deal", "cost_per_lead", "cost_per_relevant", "deals", "leads", "relevant", "revenue", "roi"]);
    }
    // (804) ב: the platforms carry the cost keys too (these leads have no click id: 'other', which has no cost)
    expect(p.platforms).toEqual([
      { platform: "other", leads: 3, relevant: 0, deals: 0, revenue: 0, cost: null, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null },
    ]);
    for (const a of p.ads as Row[]) expect(Object.keys(a).sort()).toEqual(["ad", "campaign", "deals", "leads", "relevant", "revenue"]);
    expect((p.ads as Row[]).map((a) => a.ad).sort()).toEqual(["מודעה א", "מודעה ב", "מודעה ג"]);
    const text = JSON.stringify(p);
    expect(text).not.toMatch(UUID);
    expect(text).not.toContain("ישראלה");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("050");
    expect(text).not.toContain("סוד");
    expect(text).not.toContain("cost_entries");

    // a snapshot: later leads never change it
    await lead(org, owner, "חורף", "מודעה א");
    expect(((await page(made.token)).totals as Row).leads).toBe(3);
    // an admin makes one too, and the new one counts the new lead
    const byAdmin = await create(admin);
    expect(((await page(byAdmin.token)).totals as Row).leads).toBe(4);
  });

  it("the store keeps only numbers and labels, whatever it is handed", async () => {
    const forged = {
      allowed: true,
      secret: "x",
      totals: { leads: 1, relevant: "7", deals: -2, revenue: 1.5, cost: 999 },
      by_campaign: [{ campaign: "שורה\nשנייה", leads: 1, relevant: 0, deals: 0, revenue: 0, cost: 50, lead_id: "00000000-0000-0000-0000-000000000000", email: "a@b.c" }],
      by_ad: [{ campaign: null, ad: { nested: true }, leads: 1, relevant: 0, deals: 0, revenue: 0, phone: "0501234567" }],
      by_platform: [{ platform: "evil", leads: 1 }, { platform: "meta", leads: 1, relevant: 0, deals: 0, revenue: 0 }],
    };
    const r = await run(owner, async (q) =>
      (await q<{ r: { token: string } }>(`select app.ad_report_link_store($1, now() - interval '1 day', now(), $2::jsonb) as r`, [org, JSON.stringify(forged)])).rows[0].r,
    );
    const p = await page(r.token);
    // the owner may see costs: the cost keys are rebuilt (a forged string or fraction is null, never passed on)
    const noCosts = { cost: null, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null };
    expect(p.totals).toEqual({ leads: 1, relevant: 0, deals: 0, revenue: 0, ...noCosts, cost: 999 });
    expect(p.campaigns).toEqual([{ campaign: "שורה שנייה", leads: 1, relevant: 0, deals: 0, revenue: 0, ...noCosts, cost: 50 }]);
    expect(p.ads).toEqual([{ campaign: null, ad: null, leads: 1, relevant: 0, deals: 0, revenue: 0 }]);
    expect(p.platforms).toEqual([{ platform: "meta", leads: 1, relevant: 0, deals: 0, revenue: 0, ...noCosts }]);
    expect(JSON.stringify(p)).not.toMatch(/secret|lead_id|email|phone/);
    // a member cannot reach the store either
    expect(
      (await pgError(run(member, (q) => q(`select app.ad_report_link_store($1, now() - interval '1 day', now(), $2::jsonb)`, [org, JSON.stringify(forged)])))).code,
    ).toBe("42501");
    await revoke(owner, (await list(owner)).find((l) => l.period_to)!.id as string);
  });

  it("nobody but an owner or admin of the business makes, lists or turns off a link", async () => {
    for (const u of [member, viewer, outsider]) {
      expect((await pgError(create(u))).code, u.email).toBe("42501");
      expect((await pgError(list(u))).code, u.email).toBe("42501");
    }
    expect((await pgError(asService((q) => q(`select public.ad_report_link_create($1, ${PERIOD})`, [org])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q(`select public.ad_report_link_create($1, ${PERIOD})`, [org])))).code).toBe("42501");
    const mine = await create(owner);
    // the outsider naming its own business with this business's link changes nothing
    expect(await revoke(outsider, mine.id, otherOrg)).toBe(false);
    expect((await pgError(revoke(member, mine.id))).code).toBe("42501");
    expect((await page(mine.token)).totals).toBeTruthy();
    // the outsider's own report never reaches this business's link list
    const theirs = await create(outsider, otherOrg);
    expect((await list(owner)).map((l) => l.id)).not.toContain(theirs.id);
    expect(JSON.stringify(await page(theirs.token))).not.toContain("חורף");
    await revoke(outsider, theirs.id, otherOrg);
    await revoke(owner, mine.id);
  });

  it("not found once revoked, expired, without the key or with the public pages closed", async () => {
    const made = await create(owner);
    const notFound = async () => expect((await pgError(page(made.token))).code).toBe("P0002");
    // the key off: no new link, and the old one does not open
    await setKey(org, false);
    expect((await pgError(create(owner))).hint).toBe("feature:ad_platforms");
    await notFound();
    expect((await list(owner)).find((l) => l.id === made.id)).toMatchObject({ usable: false, reason: "feature_off" });
    await setKey(org, true);
    await page(made.token);
    // public pages closed
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    try {
      await notFound();
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    await page(made.token);
    // a read-only business makes no new link
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    try {
      expect((await pgError(create(owner))).hint).toBe("org:read_only");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    // expired
    await asAdmin((q) => q("update app.ad_report_links set expires_at = now() - interval '1 second' where id = $1", [made.id]));
    await notFound();
    expect((await list(owner)).find((l) => l.id === made.id)).toMatchObject({ usable: false, reason: "expired" });
    await asAdmin((q) => q("update app.ad_report_links set expires_at = now() + interval '1 day' where id = $1", [made.id]));
    await page(made.token);
    // revoked: once, audited, gone from the list
    expect(await revoke(admin, made.id)).toBe(true);
    expect(await revoke(admin, made.id)).toBe(false);
    await notFound();
    expect((await list(owner)).map((l) => l.id)).not.toContain(made.id);
    const actions = await asAdmin(
      async (q) => (await q<{ link: string }>("select changes ->> 'link' as link from public.audit_log where entity_id = $1 order by id", [made.id])).rows,
    );
    expect(actions.map((a) => a.link)).toEqual(["created", "revoked"]);
    // an unknown or malformed token
    expect((await pgError(page("y".repeat(64)))).code).toBe("P0002");
    expect((await pgError(page("short"))).code).toBe("P0002");
  });

  it("120 views per link and 60 per sender in 10 minutes", async () => {
    const made = await create(owner);
    const sender = "b".repeat(64);
    for (let i = 0; i < 60; i += 1) expect((await page(made.token, sender)).rate_limited, `view ${i}`).toBeUndefined();
    expect(await page(made.token, sender)).toEqual({ rate_limited: true });
    // another sender still opens it, and one more after the link's window: neither may share the full sender's bucket of
    // this link (1,024 buckets keyed by the random link id, so a fixed hash would collide about once in 1,024 runs)
    const bucketOf = (h: string) =>
      asAdmin(async (q) =>
        (await q<{ b: number }>("select (((hashtextextended(app.ad_report_link_sender($1, $2), 0) % 1024) + 1024) % 1024)::int as b", [made.id, h])).rows[0].b,
      );
    const fullBucket = await bucketOf(sender);
    const apart = async (label: string) => {
      let h = label.repeat(64);
      for (let i = 0; (await bucketOf(h)) === fullBucket; i++) h = createHash("sha256").update(`ads-${label}-${i}`).digest("hex");
      return h;
    };
    const other = await apart("c");
    const later = await apart("d");
    expect((await page(made.token, other)).rate_limited).toBeUndefined();
    // the link's own window
    await asAdmin((q) => q("update app.ad_report_links set window_count = 120, window_started_at = now() where id = $1", [made.id]));
    expect(await page(made.token, "d".repeat(64))).toEqual({ rate_limited: true });
    // a new window opens it again
    await asAdmin((q) => q("update app.ad_report_links set window_started_at = now() - interval '11 minutes' where id = $1", [made.id]));
    expect((await page(made.token, later)).rate_limited).toBeUndefined();
    // no hash is stored
    const stored = await asAdmin(async (q) => (await q<{ t: string }>("select string_agg(row_to_json(c)::text, '') as t from app.ad_report_link_view_counts c")).rows[0].t);
    expect(stored).not.toContain(sender);
    await revoke(owner, made.id);
  });

  it("labels lose invisible, direction and format characters, control characters and length beyond 80 (797 א)", async () => {
    const label = (value: string) => asAdmin(async (q) => (await q<{ l: string | null }>("select app.ad_report_label(to_jsonb($1::text)) as l", [value])).rows[0].l);
    const hidden = [0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0x2028, 0x00ad, 0x061c, 0x180e, 0x2060, 0x2064, 0xfeff]
      .map((c) => String.fromCodePoint(c))
      .join("");
    expect(await label(`ח${hidden}ורף`)).toBe("חורף");
    expect(await label(`\u202eגיפ.exe`)).toBe("גיפ.exe");
    expect(await label("שורה\tשנייה\n")).toBe("שורה שנייה");
    expect(await label(hidden)).toBeNull();
    expect((await label("א".repeat(300)))!.length).toBe(80);
    expect(await label(`${"ב".repeat(79)} https://x.y`)).toBe("ב".repeat(79));
    // a link is kept as text (the page renders it as text only)
    expect(await label("https://x.y")).toBe("https://x.y");
  });

  it("campaigns and ads are ordered by the numbers the page shows, never by cost", async () => {
    // "יקר" has the higher cost and fewer leads; the report itself lists it first (cost desc)
    await lead(org, owner, "יקר", "מודעה יקרה");
    await lead(org, owner, "זול", "מודעה זולה");
    await lead(org, owner, "זול", "מודעה זולה");
    await asAdmin((q) =>
      q(
        `insert into public.ad_spend_days (organization_id, platform, integration_id, account_ref, day, campaign_ref, campaign_name, cost_agorot)
         values ($1, 'meta', null, 'acc-adr', (now() at time zone 'Asia/Jerusalem')::date - 1, 'c-expensive', 'יקר', 900000)`,
        [org],
      ),
    );
    const report = await run(owner, async (q) => (await q<{ r: { by_campaign: Row[] } }>(`select public.report_ad_performance($1, ${PERIOD}) as r`, [org])).rows[0].r);
    const reportOrder = report.by_campaign.map((c) => c.campaign).filter((c) => c === "יקר" || c === "זול");
    expect(reportOrder).toEqual(["יקר", "זול"]);
    const made = await create(owner);
    const p = await page(made.token);
    const campaigns = (p.campaigns as Row[]).map((c) => c.campaign);
    expect(campaigns.filter((c) => c === "יקר" || c === "זול")).toEqual(["זול", "יקר"]);
    // the whole list follows leads, then deals, then the label
    const leads = (p.campaigns as Row[]).map((c) => c.leads);
    expect(leads).toEqual([...leads].sort((a, b) => b - a));
    const ads = (p.ads as Row[]).map((a) => a.leads);
    expect(ads).toEqual([...ads].sort((a, b) => b - a));
    // (798) ב: the cost goes with the owner's snapshot, as the report computes it; it never steers the order
    const expensive = (p.campaigns as Array<Row & { cost: number | null; cost_per_lead: number | null; roi: number | null }>).find((c) => c.campaign === "יקר")!;
    expect(expensive).toMatchObject({ cost: 900000, cost_per_lead: 900000, cost_per_deal: null, roi: -1 });
    await revoke(owner, made.id);
  });

  it("(798) ב: an admin whose role denies seeing costs shares no cost key at all, whatever the report says", async () => {
    const role = await run(owner, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'בלי עלויות', 'admin', '{}'::jsonb, $2) returning id",
        [org, ["view_costs"]],
      )).rows[0].id);
    await run(owner, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, admin.id, role]));
    try {
      expect(await run(admin, async (q) => (await q<{ c: boolean }>("select app.can_view_costs($1) as c", [org])).rows[0].c)).toBe(false);
      const made = await create(admin);
      const p = await page(made.token);
      // backward compatible: a snapshot without costs answers exactly 021541's keys (no costs_shown), as the deployed page reads
      expect(Object.keys(p).sort()).toEqual(["ads", "brand", "built_with", "business", "campaigns", "currency", "expires_on", "period", "platforms", "taken_on", "totals"]);
      expect(p.costs_shown).toBeUndefined();
      expect(Object.keys(p.totals as object).sort()).toEqual(["deals", "leads", "relevant", "revenue"]);
      for (const c of p.campaigns as Row[]) expect(Object.keys(c).sort()).toEqual(["campaign", "deals", "leads", "relevant", "revenue"]);
      // (804) ב: no platform cost either, and a platform with spend but no lead (meta, 900000 above) is left out, as in 021541
      for (const r of p.platforms as Row[]) expect(Object.keys(r).sort()).toEqual(["deals", "leads", "platform", "relevant", "revenue"]);
      expect((p.platforms as Row[]).every((r) => r.leads > 0)).toBe(true);
      expect(JSON.stringify(p)).not.toMatch(/"cost"|"cost_per|"roi"|900000/);
      // a forged report with costs handed straight to the store keeps none either
      const forged = { allowed: true, totals: { leads: 1, cost: 5, roi: 1 }, by_campaign: [{ campaign: "x", leads: 1, cost: 5 }] };
      const r = await run(admin, async (q) =>
        (await q<{ r: { token: string; id: string } }>(`select app.ad_report_link_store($1, now() - interval '1 day', now(), $2::jsonb) as r`, [org, JSON.stringify(forged)])).rows[0].r,
      );
      expect(JSON.stringify(await page(r.token))).not.toMatch(/"cost"|"cost_per|"roi"/);
      await revoke(admin, made.id);
      await revoke(admin, r.id);
    } finally {
      await run(owner, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, admin.id]));
    }
  });

  it("(799) ג: a link lives 30, 90 or 365 days (90 by default); any other lifetime is refused", async () => {
    for (const days of [30, 365]) {
      const made = await create(owner, org, days);
      const life = (new Date(made.expires_at).getTime() - Date.now()) / 86_400_000;
      expect(life).toBeGreaterThan(days - 0.1);
      expect(life).toBeLessThan(days + 0.1);
      const audit = await asAdmin(async (q) => (await q<{ d: string }>("select changes ->> 'days' as d from public.audit_log where entity_id = $1", [made.id])).rows[0]);
      expect(audit.d).toBe(String(days));
      await revoke(owner, made.id);
    }
    for (const days of [0, 7, 89, 91, 366, -90]) {
      const e = await pgError(create(owner, org, days));
      expect(e.code, String(days)).toBe("22023");
      expect(e.hint).toBe("ad_report_link:days");
    }
    expect((await pgError(run(owner, (q) => q(`select public.ad_report_link_create($1, ${PERIOD}, null)`, [org]))))).toMatchObject({ hint: "ad_report_link:days" });
    // the store judges it too
    const e = await pgError(run(owner, (q) => q(`select app.ad_report_link_store($1, now() - interval '1 day', now(), '{"allowed": true}'::jsonb, 14)`, [org])));
    expect(e.hint).toBe("ad_report_link:days");
    // the old three-argument signature is retired without grants
    const retired = await asAdmin(async (q) =>
      (await q<{ name: string; auth: boolean; service: boolean }>(
        `select n.nspname || '.' || p.proname as name, has_function_privilege('authenticated', p.oid, 'execute') as auth,
                has_function_privilege('service_role', p.oid, 'execute') as service
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like 'ad_report%021542_retired' order by 1`,
      )).rows);
    expect(retired.map((r) => r.name)).toEqual([
      "app.ad_report_link_create_021542_retired", "app.ad_report_link_store_021542_retired", "app.ad_report_snapshot_021542_retired",
    ]);
    for (const r of retired) expect(r).toMatchObject({ auth: false, service: false });
  });

  it("(804) ב, (805) ב: cost per platform and per relevant lead, only with the costs, never per ad, only of the business", async () => {
    // two Meta leads (a click id), one of them relevant (contacted); spend pulled today for Meta and Google; another business's
    // Google spend that must never show
    const m1 = await lead(org, owner, "מטא", "מודעת מטא");
    const m2 = await lead(org, owner, "מטא", "מודעת מטא");
    await asAdmin((q) => q("update public.leads set fbclid = 'fb-' || id::text where id = any($1::uuid[])", [[m1, m2]]));
    await asAdmin((q) => q("update public.leads set last_contacted_at = now() where id = $1", [m1]));
    const spend = (orgId: string, platform: string, ref: string, name: string, cost: number) =>
      asAdmin((q) =>
        q(
          `insert into public.ad_spend_days (organization_id, platform, integration_id, account_ref, day, campaign_ref, campaign_name, cost_agorot)
           values ($1, $2, null, 'acc-804', (now() at time zone 'Asia/Jerusalem')::date, $3, $4, $5)`,
          [orgId, platform, ref, name, cost],
        ),
      );
    await spend(org, "meta", "c-meta", "מטא", 100000);
    await spend(org, "google", "c-google", "גוגל", 30000);
    await spend(otherOrg, "google", "c-secret", "סוד של עסק אחר", 777777);

    type Platform = Row & { platform: string; cost: number | null; cost_per_lead: number | null; cost_per_relevant: number | null; cost_per_deal: number | null; roi: number | null };
    const report = await run(owner, async (q) =>
      (await q<{ r: { totals: Answer; by_platform: Platform[]; by_ad: Answer[]; by_campaign: Answer[] } }>(`select public.report_ad_performance($1, ${PERIOD}) as r`, [org])).rows[0].r,
    );
    const by = Object.fromEntries(report.by_platform.map((r) => [r.platform, r]));
    // Meta: 900000 (the campaign "יקר" above) + 100000; 2 leads, 1 relevant, no won deal
    expect(by.meta).toMatchObject({ leads: 2, relevant: 1, deals: 0, cost: 1000000, cost_per_lead: 500000, cost_per_relevant: 1000000, cost_per_deal: null, roi: -1 });
    // Google: spend and no lead in the period, so listed with 0 leads and no ratio; the other business's spend is not counted
    expect(by.google).toMatchObject({ leads: 0, relevant: 0, cost: 30000, cost_per_lead: null, cost_per_relevant: null, roi: -1 });
    // 'other' has no ad account
    expect(by.other).toMatchObject({ cost: null, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null });
    expect(JSON.stringify(report)).not.toContain("777777");
    // never per ad
    for (const a of report.by_ad) expect(Object.keys(a).sort()).toEqual(["ad", "campaign", "deals", "leads", "relevant", "revenue"]);
    // (805) ב: the cost per relevant lead beside the cost per lead on the totals and the campaigns too
    expect(report.totals).toHaveProperty("cost_per_relevant");
    for (const c of report.by_campaign) expect(c).toHaveProperty("cost_per_relevant");

    // a member reads no report; an admin whose role denies costs gets the platform rows without a cost
    expect(await run(member, async (q) => (await q<{ r: Answer }>(`select public.report_ad_performance($1, ${PERIOD}) as r`, [org])).rows[0].r)).toEqual({ allowed: false });

    // the owner's snapshot keeps the platform costs as the report computed them, ordered by the platform key
    const made = await create(owner);
    const p = await page(made.token);
    const platforms = p.platforms as Platform[];
    expect(platforms.map((r) => r.platform)).toEqual(["google", "meta", "other"]);
    expect(platforms.find((r) => r.platform === "meta")).toEqual({
      platform: "meta", leads: 2, relevant: 1, deals: 0, revenue: 0, cost: 1000000, cost_per_lead: 500000, cost_per_relevant: 1000000, cost_per_deal: null, roi: -1,
    });
    expect(platforms.find((r) => r.platform === "google")).toMatchObject({ leads: 0, cost: 30000, cost_per_relevant: null, roi: -1 });
    expect(p.totals).toHaveProperty("cost_per_relevant");
    for (const a of p.ads as Answer[]) expect(Object.keys(a).sort()).toEqual(["ad", "campaign", "deals", "leads", "relevant", "revenue"]);
    expect(JSON.stringify(p)).not.toContain("777777");
    expect(JSON.stringify(p)).not.toContain("סוד");
    await revoke(owner, made.id);

    // the same admin with a role that denies costs: the report's platform rows carry null costs and the snapshot none
    const role = await run(owner, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'בלי עלויות 804', 'admin', '{}'::jsonb, $2) returning id",
        [org, ["view_costs"]],
      )).rows[0].id);
    await run(owner, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, admin.id, role]));
    try {
      const r = await run(admin, async (q) => (await q<{ r: { by_platform: Platform[] } }>(`select public.report_ad_performance($1, ${PERIOD}) as r`, [org])).rows[0].r);
      // spend is not read without the right, so Google (spend only) is not listed and no platform has a cost
      expect(r.by_platform.map((x) => x.platform).sort()).toEqual(["meta", "other"]);
      for (const x of r.by_platform) expect([x.cost, x.cost_per_lead, x.cost_per_relevant, x.cost_per_deal, x.roi]).toEqual([null, null, null, null, null]);
      const theirs = await create(admin);
      const q2 = await page(theirs.token);
      expect(q2.costs_shown).toBeUndefined();
      for (const x of q2.platforms as Row[]) expect(Object.keys(x).sort()).toEqual(["deals", "leads", "platform", "relevant", "revenue"]);
      expect(JSON.stringify(q2)).not.toMatch(/"cost"|"cost_per|"roi"|1000000|30000/);
      await revoke(admin, theirs.id);
    } finally {
      await run(owner, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, admin.id]));
    }
  });

  it("(800) ב: snapshots are removed 30 days after they expired or were turned off, and only those", async () => {
    const keep = await create(owner);
    const expiredRecently = await create(owner);
    const expiredLong = await create(owner);
    const revokedRecently = await create(owner);
    const revokedLong = await create(owner);
    await page(expiredLong.token, "e".repeat(64));
    await asAdmin((q) => q("update app.ad_report_links set expires_at = now() - interval '29 days' where id = $1", [expiredRecently.id]));
    await asAdmin((q) => q("update app.ad_report_links set expires_at = now() - interval '31 days' where id = $1", [expiredLong.id]));
    await revoke(owner, revokedRecently.id);
    await revoke(owner, revokedLong.id);
    await asAdmin((q) => q("update app.ad_report_links set revoked_at = now() - interval '31 days' where id = $1", [revokedLong.id]));
    const ids = [keep.id, expiredRecently.id, expiredLong.id, revokedRecently.id, revokedLong.id];
    const left = async () =>
      asAdmin(async (q) => (await q<{ id: string }>("select id from app.ad_report_links where id = any($1::uuid[])", [ids])).rows.map((r) => r.id).sort());
    // the cron's wrapper runs the pasted purge
    const n = await asAdmin(async (q) => (await q<{ n: number }>("select app.run_ad_report_links_purge() as n")).rows[0].n);
    expect(n).toBeGreaterThanOrEqual(2);
    expect(await left()).toEqual([keep.id, expiredRecently.id, revokedRecently.id].sort());
    // the removed link's view counters went with it; its audit entries stay
    const counters = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from app.ad_report_link_view_counts where link_id = $1", [expiredLong.id])).rows[0].n);
    expect(Number(counters)).toBe(0);
    const audit = await asAdmin(async (q) => (await q<{ n: string }>("select count(*) as n from public.audit_log where entity_id = $1", [expiredLong.id])).rows[0].n);
    expect(Number(audit)).toBe(1);
    // a batch of 0 removes nothing; nobody but the server runs it
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.ad_report_links_purge_rows(0) as n")).rows[0].n)).toBe(0);
    for (const fn of ["app.ad_report_links_purge_rows(integer)", "app.run_ad_report_links_purge()"]) {
      const g = await asAdmin(async (q) =>
        (await q<{ a: boolean; s: boolean }>(`select has_function_privilege('authenticated', $1::regprocedure, 'execute') as a, has_function_privilege('service_role', $1::regprocedure, 'execute') as s`, [fn])).rows[0]);
      expect(g, fn).toEqual({ a: false, s: false });
    }
    await revoke(owner, keep.id);
    await revoke(owner, expiredRecently.id);
  });

  it("at most 20 live links a business", async () => {
    const live = async () =>
      asAdmin(async (q) => Number((await q<{ n: string }>("select count(*) as n from app.ad_report_links where organization_id = $1 and token_hash is not null and expires_at > now()", [org])).rows[0].n));
    const made: string[] = [];
    while ((await live()) < 20) made.push((await create(owner)).id);
    expect((await pgError(create(owner))).hint).toBe("ad_report_link:max");
    // an expired link does not count
    await asAdmin((q) => q("update app.ad_report_links set expires_at = now() - interval '1 second' where id = $1", [made[0]]));
    await create(owner);
  });
});
