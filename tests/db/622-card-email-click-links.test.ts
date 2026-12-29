import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, closePool, createOrg, createUser, insertLead } from "./helpers";

/**
 * EML-06, owner's answer (1058) ב (migration _card_email_click_links.sql): one rule for click counting. An email sent from a
 * record card gets click tokens by the CMP-03 rule of campaign emails: the business's closed list of links and, while
 * switched on, its own website's domain; only while the tracking switch and the plan key hold; never our own pages, a payment
 * page or a card-update page; never while the platform's outside-link switch holds the business.
 */
const SITE = "https://mexuz.test";
const LISTED = "https://example.com/offer";
const OWN = "https://www.mybiz.co.il/sale";
const OTHER = "https://other.example.org/x";

type Claimed = { id: string; lease: string };
type Tracking = { open: string; links: Record<string, string> };

afterAll(closePool);

describe("clicks in card emails by the campaign rule (EML-06, owner (1058) ב)", () => {
  let owner: { id: string }, member: { id: string };
  let org: string, orgB: string, lead: string, t: string;

  const settings = (o: string, values: Record<string, unknown>) => {
    const cols = Object.keys(values);
    return asAdmin((q) =>
      q(
        `insert into public.org_message_settings (organization_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})
         on conflict (organization_id) do update set ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}`,
        [o, ...Object.values(values)],
      ),
    );
  };
  const allow = (o: string, on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
        o,
        JSON.stringify({ email_tracking: on }),
      ]),
    );
  const cardJob = async (): Promise<Claimed> => {
    const id = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [
            org,
            JSON.stringify({ channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id }),
          ])
        ).rows[0].id,
    );
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const job = rows.find((r) => r.id === id);
    expect(job, "claimed").toBeDefined();
    return job as Claimed;
  };
  const mint = (job: Claimed, links: string[]) =>
    asAdmin(async (q) => (await q<{ r: Tracking | null }>("select app.email_tracking_mint($1, $2, $3, $4::jsonb) as r", [job.id, job.lease, SITE, JSON.stringify(links)])).rows[0].r);
  const track = (token: string) =>
    asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.email_track($1, 'click', null) as r", [token])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("cc-owner");
    org = await createOrg(owner.id, "עסק ההקלקות");
    member = await addMember(org, owner.id, "member", "cc-member");
    orgB = await createOrg((await createUser("cc-owner-b")).id, "עסק אחר");
    lead = await insertLead(member.id, org, { full_name: "רון לוי", email: "ron-cc@example.test", owner_id: member.id });
    t = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'cc', 'email', 'requested_document', 'שלום', 'שלום {שם פרטי}') returning id",
            [org],
          )
        ).rows[0].id,
    );
    await allow(org, true);
    await allow(orgB, true);
    await asAdmin((q) => q("update public.organizations set website = 'https://mybiz.co.il' where id = $1", [org]));
    await settings(org, { email_tracking: true, campaign_click_links: [LISTED], campaign_click_site: false });
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));

  it("a listed link in a card email is wrapped and its click counted; a link off the list is left as it is", async () => {
    const job = await cardJob();
    const minted = await mint(job, [LISTED, OTHER, OWN]);
    expect(Object.keys(minted?.links ?? {})).toEqual([LISTED]);
    const token = String(minted!.links[LISTED]).split("/").pop()!;
    expect(await track(token)).toEqual({ status: "ok", url: LISTED });
    const stats = await asAdmin(async (q) => (await q<{ clicks: number }>("select clicks from app.email_tracking_stats where job_id = $1", [job.id])).rows[0]);
    expect(stats.clicks).toBe(1);
  });

  it("the own-site switch adds the business's own domain", async () => {
    await settings(org, { campaign_click_site: true });
    try {
      expect(Object.keys((await mint(await cardJob(), [OWN, OTHER]))?.links ?? {})).toEqual([OWN]);
    } finally {
      await settings(org, { campaign_click_site: false });
    }
  });

  it("never our own pages, a payment page or a card-update page, even when listed", async () => {
    const pay = "https://pay.provider.example/p/abc";
    const card = "https://pay.provider.example/card/update/xyz";
    await asAdmin(async (q) => {
      // the business's own payment page and provider card page, as their tables keep them (constraints off for the fixture)
      await q("set local session_replication_role = replica");
      const contact = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'דנה') returning id", [org])).rows[0].id;
      await q(
        "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, expires_at, provider, hosted_url) values ($1, $2, 100, current_date + 1, now() + interval '1 day', 'fake', $3)",
        [org, contact, pay],
      );
      await q("insert into app.recurring_charge_setups (organization_id, billing_id, provider, hosted_url) values ($1, gen_random_uuid(), 'fake', $2)", [org, card]);
    });
    await settings(org, { campaign_click_links: [LISTED, pay, card, `${SITE}/f/x`] });
    try {
      const minted = await mint(await cardJob(), [LISTED, pay, card, `${SITE}/f/x`, `${SITE}/api/forms/unsub/${"a".repeat(64)}`]);
      expect(Object.keys(minted?.links ?? {})).toEqual([LISTED]);
    } finally {
      await settings(org, { campaign_click_links: [LISTED] });
    }
  });

  it("another business's payment page at the same address never unwraps this business's listed link", async () => {
    const shared = "https://shared.example.net/page";
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      const c = (await q<{ id: string }>("insert into public.contacts (organization_id, first_name) values ($1, 'אחר') returning id", [orgB])).rows[0].id;
      await q(
        "insert into public.payment_links (organization_id, contact_id, amount_agorot, expires_on, expires_at, provider, hosted_url) values ($1, $2, 100, current_date + 1, now() + interval '1 day', 'fake', $3)",
        [orgB, c, shared],
      );
      await q("insert into app.recurring_charge_setups (organization_id, billing_id, provider, hosted_url) values ($1, gen_random_uuid(), 'fake', $2)", [orgB, shared]);
    });
    await settings(org, { campaign_click_links: [LISTED, shared] });
    try {
      expect(Object.keys((await mint(await cardJob(), [shared]))?.links ?? {})).toEqual([shared]);
    } finally {
      await settings(org, { campaign_click_links: [LISTED] });
    }
  });

  it("the exclusion reads through the partial md5 indexes", async () => {
    const plan = await asAdmin(async (q) => {
      await q("set local enable_seqscan = off");
      return (
        await q<{ "QUERY PLAN": string }>(
          "explain select 1 from public.payment_links pl where pl.organization_id = $1 and pl.hosted_url is not null and md5(pl.hosted_url) = md5($2::text) and pl.hosted_url = $2::text",
          [org, LISTED],
        )
      ).rows
        .map((r) => r["QUERY PLAN"])
        .join("\n");
    });
    expect(plan).toContain("payment_links_hosted_url_md5_idx");
  });

  it("nothing with the tracking switch off, without the plan key, or while the outside-link switch holds the business", async () => {
    await settings(org, { email_tracking: false });
    expect(await mint(await cardJob(), [LISTED])).toBeNull();
    await settings(org, { email_tracking: true });
    await allow(org, false);
    expect(await mint(await cardJob(), [LISTED])).toBeNull();
    await allow(org, true);
    await asAdmin((q) =>
      q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]),
    );
    expect((await mint(await cardJob(), [LISTED]))?.links).toEqual({});
    await asAdmin((q) => q("update app.qr_external_blocks set blocked = false where organization_id = $1", [org]));
  });

  it("another business's list and switch are never read", async () => {
    await settings(org, { campaign_click_links: [] });
    await settings(orgB, { email_tracking: true, campaign_click_links: [LISTED], campaign_click_site: true });
    try {
      expect((await mint(await cardJob(), [LISTED]))?.links).toEqual({});
    } finally {
      await settings(org, { campaign_click_links: [LISTED] });
    }
  });
});
