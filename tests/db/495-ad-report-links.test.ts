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
const REVIEWED_MD5: Record<string, string> = {
  "public.ad_report_public": "8b213e5936b5e9d64c71a5923bc98c1b",
  "app.ad_report_snapshot": "416047e34af6afea78c0beb4fb1acc1f",
  "app.ad_report_label": "15ba82ecee83a2c8669fbd7845d2886d",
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
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify({ ad_platforms: on })]));
  const PERIOD = "now() - interval '30 days', now() + interval '1 day'";
  const create = (u: U, orgId = org) =>
    run(u, async (q) => (await q<{ r: { token: string; id: string; expires_at: string } }>(`select public.ad_report_link_create($1, ${PERIOD}) as r`, [orgId])).rows[0].r);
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
    expect(by["app.ad_report_label"].md5).toBe(REVIEWED_MD5["app.ad_report_label"]);
    for (const name of ["public.ad_report_link_create", "public.ad_report_link_revoke", "public.ad_report_links_list"]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: true });
    }
    // the store is reachable by authenticated only for the invoker wrapper (schema app is not in the API)
    expect(by["app.ad_report_link_store"]).toMatchObject({ anon: false, authenticated: true, service: false });
    for (const name of ["app.ad_report_snapshot", "app.ad_report_link_usable", "app.ad_report_link_sender", "app.ad_report_label", "app.ad_report_number"]) {
      expect(by[name], name).toMatchObject({ anon: false, authenticated: false, service: false });
    }
    expect((await pgError(asAnon((q) => q("select public.ad_report_public($1, null)", ["x".repeat(64)])))).code).toBe("42501");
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
    expect(Object.keys(p).sort()).toEqual(["ads", "brand", "built_with", "business", "campaigns", "currency", "expires_on", "period", "platforms", "taken_on", "totals"]);
    expect(p.business).toEqual({ display_name: "עסק הדוח" });
    expect(p.totals).toEqual({ leads: 3, relevant: 0, deals: 0, revenue: 0 });
    const campaigns = p.campaigns as Row[];
    expect(campaigns.map((c) => c.campaign).sort()).toEqual(["חורף", "קיץ"]);
    for (const c of campaigns) expect(Object.keys(c).sort()).toEqual(["campaign", "deals", "leads", "relevant", "revenue"]);
    for (const a of p.ads as Row[]) expect(Object.keys(a).sort()).toEqual(["ad", "campaign", "deals", "leads", "relevant", "revenue"]);
    expect((p.ads as Row[]).map((a) => a.ad).sort()).toEqual(["מודעה א", "מודעה ב", "מודעה ג"]);
    const text = JSON.stringify(p);
    expect(text).not.toMatch(UUID);
    expect(text).not.toContain("ישראלה");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("050");
    expect(text).not.toContain("סוד");
    expect(text).not.toContain("cost");

    // a snapshot: later leads never change it
    await lead(org, owner, "חורף", "מודעה א");
    expect((await page(made.token)).totals).toEqual({ leads: 3, relevant: 0, deals: 0, revenue: 0 });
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
    expect(p.totals).toEqual({ leads: 1, relevant: 0, deals: 0, revenue: 0 });
    expect(p.campaigns).toEqual([{ campaign: "שורה שנייה", leads: 1, relevant: 0, deals: 0, revenue: 0 }]);
    expect(p.ads).toEqual([{ campaign: null, ad: null, leads: 1, relevant: 0, deals: 0, revenue: 0 }]);
    expect(p.platforms).toEqual([{ platform: "meta", leads: 1, relevant: 0, deals: 0, revenue: 0 }]);
    expect(JSON.stringify(p)).not.toMatch(/secret|cost|lead_id|email|phone/);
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
    // another sender still opens it
    expect((await page(made.token, "c".repeat(64))).rate_limited).toBeUndefined();
    // the link's own window
    await asAdmin((q) => q("update app.ad_report_links set window_count = 120, window_started_at = now() where id = $1", [made.id]));
    expect(await page(made.token, "d".repeat(64))).toEqual({ rate_limited: true });
    // a new window opens it again
    await asAdmin((q) => q("update app.ad_report_links set window_started_at = now() - interval '11 minutes' where id = $1", [made.id]));
    expect((await page(made.token, "d".repeat(64))).rate_limited).toBeUndefined();
    // no hash is stored
    const stored = await asAdmin(async (q) => (await q<{ t: string }>("select string_agg(row_to_json(c)::text, '') as t from app.ad_report_link_view_counts c")).rows[0].t);
    expect(stored).not.toContain(sender);
    await revoke(owner, made.id);
  });

  it("labels lose invisible, direction and format characters, control characters and length beyond 200", async () => {
    const label = (value: string) => asAdmin(async (q) => (await q<{ l: string | null }>("select app.ad_report_label(to_jsonb($1::text)) as l", [value])).rows[0].l);
    const hidden = [0x200b, 0x200e, 0x200f, 0x202a, 0x202e, 0x2066, 0x2069, 0x2028, 0x00ad, 0x061c, 0x180e, 0x2060, 0x2064, 0xfeff]
      .map((c) => String.fromCodePoint(c))
      .join("");
    expect(await label(`ח${hidden}ורף`)).toBe("חורף");
    expect(await label(`\u202eגיפ.exe`)).toBe("גיפ.exe");
    expect(await label("שורה\tשנייה\n")).toBe("שורה שנייה");
    expect(await label(hidden)).toBeNull();
    expect((await label("א".repeat(300)))!.length).toBe(200);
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
    expect(JSON.stringify(p)).not.toContain("900000");
    await revoke(owner, made.id);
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
