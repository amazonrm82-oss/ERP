import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Tracking = { open: string; links: Record<string, string> };

const KEY = "test-consent-key";
const SITE = "https://mexuz.test";
const LISTED = "https://example.com/offer";
const OWN = "https://www.mybiz.co.il/sale";
const OTHER = "https://other.example.org/x";

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

/**
 * CMP-03, owner (1028) א: a campaign email's clicks are counted only while the business's EML-06 switch is on, and only for a
 * link on the business's own closed list (exact links it keeps, and, while switched on, its own website's domain); the
 * redirect goes only to the stored target through the existing route; the report and the A/B card show the clicks.
 */
describe("clicks in campaign emails (CMP-03, owner (1028) א)", () => {
  let owner: U, member: U;
  let org: string;
  let segment: string;
  let contacts: string[];
  let tpl: string;

  const settings = (values: Record<string, unknown>, u?: U) => {
    const cols = Object.keys(values);
    const sql = `insert into public.org_message_settings (organization_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})
                 on conflict (organization_id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}`;
    return u ? asUser(u.id, (q) => q(sql, [org, ...Object.values(values)])) : asAdmin((q) => q(sql, [org, ...Object.values(values)]));
  };
  const campaign = async (extra: Record<string, unknown> = {}) => {
    const id = await asUser(owner.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: org, name: `cl-${Math.random().toString(36).slice(2, 8)}`, channel: "email", segment_id: segment, message_template_id: tpl, ...extra };
      const cols = Object.keys(row);
      return (await q<{ id: string }>(`insert into public.campaigns (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).rows[0].id;
    });
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, contacts]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 2)", [org, id]));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
    return id;
  };
  const rows = (id: string) =>
    asAdmin(async (q) => (await q<{ id: string; variant: string | null; job_id: string | null }>("select id, variant, job_id from public.campaign_recipients where campaign_id = $1 order by id", [id])).rows);
  const compose = async (jobId: string) => {
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 200) as r")).rows[0].r);
    const job = claimed.find((r) => r.id === jobId)!;
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).rows[0].r);
  };
  const clearQueue = () => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
  const track = (url: string, kind: "open" | "click") =>
    asService(async (q) => (await q<{ r: { status: string; url?: string } }>("select public.email_track($1, $2, null) as r", [url.split("/").pop(), kind])).rows[0].r);
  const report = (id: string) => asUser(owner.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_report($1, $2) as r", [org, id])).rows[0].r);

  beforeAll(async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    owner = await createUser("cl-owner");
    org = await createOrg(owner.id, "עסק ההקלקות");
    member = await addMember(org, owner.id, "member", "cl-member");
    await allow(org, { segments: true, campaigns: true, email_tracking: true });
    await asAdmin(async (q) => {
      await q("update public.organizations set phone = '03-5550000', website = 'https://mybiz.co.il' where id = $1", [org]);
      await q(
        "insert into public.org_document_settings (organization_id, address_line, city) values ($1, 'הרצל 1', 'תל אביב') on conflict (organization_id) do update set address_line = excluded.address_line, city = excluded.city",
        [org],
      );
    });
    await settings({ window_from: "00:00", window_until: "24:00", skip_rest_days: false, email_tracking: true });
    contacts = [];
    for (let i = 0; i < 2; i++) {
      const id = await asAdmin(async (q) =>
        (
          await q<{ id: string }>("insert into public.contacts (organization_id, first_name, last_name, email, owner_id) values ($1, $2, 'כהן', $3, $4) returning id", [
            org,
            `נמען${i}`,
            `cl${i}@example.test`,
            owner.id,
          ])
        ).rows[0].id,
      );
      await asAdmin((q) => q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, id]));
      contacts.push(id);
    }
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'contact', 'static', 'לקוחות') returning id", [org])).rows[0].id,
    );
    for (const c of contacts) await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, contact_id) values ($1, $2, $3)", [org, segment, c]));
    const blocks = [
      { type: "heading", text: "שלום {שם פרטי}" },
      { type: "button", label: "מבצע", url: LISTED },
      { type: "button", label: "האתר", url: OWN },
      { type: "button", label: "אחר", url: OTHER },
    ];
    const text = await asAdmin(async (q) => (await q<{ t: string }>("select app.email_blocks_text($1::jsonb) as t", [JSON.stringify(blocks)])).rows[0].t);
    tpl = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.message_templates (organization_id, name, channel, message_type, subject, body, email_blocks) values ($1, 'קליקים', 'email', 'marketing', 'מבצע לך', $2, $3) returning id",
          [org, text, JSON.stringify(blocks)],
        )
      ).rows[0].id,
    );
  });

  it("keeps the list closed: plain https links of the QR rule, each once, at most 20; written by owners and admins only", async () => {
    for (const bad of [["http://example.com"], ["https://a b.com"], [LISTED, LISTED], ["javascript:alert(1)"]]) {
      expect((await pgError(settings({ campaign_click_links: bad }, owner))).hint, JSON.stringify(bad)).toBe("campaign_links:invalid");
    }
    const many = Array.from({ length: 21 }, (_, i) => `https://example.com/${i}`);
    expect((await pgError(settings({ campaign_click_links: many }, owner))).hint).toBe("campaign_links:max");
    await settings({ campaign_click_links: [LISTED] }, owner);
    // a member's update reaches no row (the table's own policies)
    const changed = await asUser(member.id, async (q) =>
      (await q("update public.org_message_settings set campaign_click_links = '{}' where organization_id = $1", [org])).rowCount,
    );
    expect(changed).toBe(0);
    const stored = await asUser(member.id, async (q) =>
      (await q<{ l: string[]; s: boolean }>("select campaign_click_links as l, campaign_click_site as s from public.org_message_settings where organization_id = $1", [org])).rows[0],
    );
    expect(stored).toEqual({ l: [LISTED], s: false });
  });

  it("mints a click token only for a listed link (and the own site while switched on), never for another link", async () => {
    await settings({ campaign_click_links: [LISTED], campaign_click_site: false });
    await clearQueue();
    let id = await campaign();
    let t = (await compose((await rows(id))[0].job_id!)).tracking as Tracking;
    expect(Object.keys(t.links)).toEqual([LISTED]);
    await settings({ campaign_click_site: true });
    await clearQueue();
    id = await campaign();
    t = (await compose((await rows(id))[0].job_id!)).tracking as Tracking;
    expect(Object.keys(t.links).sort()).toEqual([LISTED, OWN].sort());
    for (const via of Object.values(t.links)) expect(via).toMatch(/^https:\/\/mexuz\.test\/api\/email\/c\/[0-9a-f]{64}$/);
    // the click redirects only to the stored target and counts
    expect(await track(t.links[OWN], "click")).toEqual({ status: "ok", url: OWN });
    expect(await track(t.open, "open")).toEqual({ status: "ok" });
    const r = await report(id);
    expect(r).toMatchObject({ tracked: true, clicks_tracked: true, opened: 1, clicked: 1 });
    // the list cleared and the site off: no click token
    await settings({ campaign_click_links: [], campaign_click_site: false });
    await clearQueue();
    id = await campaign();
    t = (await compose((await rows(id))[0].job_id!)).tracking as Tracking;
    expect(t.links).toEqual({});
  });

  it("counts nothing with the EML-06 switch off; the report then says not measured", async () => {
    await settings({ email_tracking: false, campaign_click_links: [LISTED] });
    await clearQueue();
    const id = await campaign();
    expect(await compose((await rows(id))[0].job_id!)).not.toHaveProperty("tracking");
    expect(await report(id)).toMatchObject({ tracked: false, clicks_tracked: false, opened: null, clicked: null });
    await settings({ email_tracking: true });
  });

  it("the A/B counts carry clicks beside opens", async () => {
    await settings({ campaign_click_links: [LISTED] });
    await clearQueue();
    const id = await campaign({ subject_b: "נושא ב", ab_share: 50, ab_wait_hours: 1 });
    const row = (await rows(id)).find((x) => x.variant !== null)!;
    const t = (await compose(row.job_id!)).tracking as Tracking;
    await track(t.links[LISTED], "click");
    const status = await asUser(owner.id, async (q) => (await q<{ r: { counts: Record<string, Record<string, number>> } }>("select public.campaign_ab_status($1, $2) as r", [org, id])).rows[0].r);
    expect(status.counts[row.variant!]).toMatchObject({ clicked: 1, opened: 0 });
    const other = row.variant === "a" ? "b" : "a";
    expect(status.counts[other].clicked).toBe(0);
  });

  it("the report's counts are for the campaign's readers only", async () => {
    const id = (await asAdmin(async (q) => (await q<{ id: string }>("select id from public.campaigns where organization_id = $1 limit 1", [org])).rows[0])).id;
    const outsider = await createUser("cl-outsider");
    expect(await asUser(outsider.id, async (q) => (await q<{ r: unknown }>("select app.campaign_tracking_counts($1, $2) as r", [org, id])).rows[0].r)).toBeNull();
  });

  // review: the mint is asked directly on a claimed job's live lease with the links an email lists
  const claimFirst = async (id: string) => {
    const jobId = (await rows(id))[0].job_id!;
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 200) as r")).rows[0].r);
    const job = claimed.find((r) => r.id === jobId)!;
    expect(job, "claimed").toBeDefined();
    return job;
  };
  const mint = (job: { id: string; lease: string }, links: string[]) =>
    asAdmin(async (q) => (await q<{ r: Tracking | null }>("select app.email_tracking_mint($1, $2, $3, $4::jsonb) as r", [job.id, job.lease, SITE, JSON.stringify(links)])).rows[0].r);
  const freshJob = async () => {
    await clearQueue();
    return claimFirst(await campaign());
  };

  it("review 1: the listed link gets its token however many other links come before it", async () => {
    const LAST = "https://zzz.example.net/listed";
    await settings({ campaign_click_links: [LAST], campaign_click_site: false, email_tracking: true });
    const others = Array.from({ length: 12 }, (_, i) => `https://aaa.example.net/${String(i).padStart(2, "0")}`);
    const t = await mint(await freshJob(), [...others, LAST]);
    expect(Object.keys(t?.links ?? {})).toEqual([LAST]);
    // at most 10 an email, all of them listed
    const listed = Array.from({ length: 12 }, (_, i) => `https://listed.example.net/${String(i).padStart(2, "0")}`);
    await settings({ campaign_click_links: listed });
    const many = await mint(await freshJob(), [...others, ...listed]);
    expect(Object.keys(many?.links ?? {})).toHaveLength(10);
    for (const url of Object.keys(many?.links ?? {})) expect(listed).toContain(url);
  });

  it("review 2 and 4: never our own pages (the unsubscribe link, another port, case, query or subdomain of our host), even when listed", async () => {
    const ownPages = ["https://mexuz.test:8443/f/x?y=1", "https://www.mexuz.test/f/abc", "https://api.mexuz.test/x"];
    await settings({ campaign_click_links: [...ownPages, LISTED], campaign_click_site: false, email_tracking: true });
    const unsub = `${SITE}/api/forms/unsub/${"a".repeat(64)}`;
    const t = await mint(await freshJob(), [unsub, "https://MEXUZ.test/f/q", ...ownPages, LISTED]);
    expect(Object.keys(t?.links ?? {})).toEqual([LISTED]);
  });

  it("review 4: nothing minted while the platform's outside-link switch holds the business, or without the plan key", async () => {
    await settings({ campaign_click_links: [LISTED], email_tracking: true });
    await asAdmin((q) =>
      q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]),
    );
    const blocked = await mint(await freshJob(), [LISTED]);
    expect(blocked?.links).toEqual({});
    await asAdmin((q) => q("update app.qr_external_blocks set blocked = false where organization_id = $1", [org]));
    expect(Object.keys((await mint(await freshJob(), [LISTED]))?.links ?? {})).toEqual([LISTED]);
    await allow(org, { email_tracking: false });
    expect(await mint(await freshJob(), [LISTED])).toBeNull();
    await allow(org, { email_tracking: true });
  });
});
