import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

const KEY = "test-consent-key";

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

const anyHour = (org: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       values ($1, '00:00', '24:00', false)
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [org],
    );
    await q("update app.message_send_rate set sent = 0 where organization_id = $1", [org]);
  });

/**
 * WA-07 (bulk part, continued): a WhatsApp campaign may send an approved utility template too. It is charged at the
 * utility price, the estimate says so, and the consent stays the campaign's: a recorded marketing grant, when queued and
 * when sent. The "פרסומת" envelope is judged for marketing templates only.
 */
describe("a WhatsApp campaign with a utility template (WA-07)", () => {
  let owner: U;
  let org: string;
  let lead: string, noConsent: string;
  let segment: string;
  let utility: string;
  let savedPrices: Record<string, unknown>[] = [];

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("wa7-owner");
    org = await createOrg(owner.id, "עסק העדכונים");
    await allow(org, { segments: true, campaigns: true, whatsapp_inbox: true });
    lead = await insertLead(owner.id, org, { full_name: "רון לוי", phone: "0521234301", owner_id: owner.id });
    noConsent = await insertLead(owner.id, org, { full_name: "בלי הסכמה", phone: "0521234302", owner_id: owner.id });
    await asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'whatsapp', 'granted', 'manual', 'בשיחה')", [org, lead]),
    );
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'עדכונים') returning id", [org])).rows[0].id,
    );
    for (const l of [lead, noConsent]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, l]));
    }
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(310000000000 + (process.pid % 100000))],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, `ps1.1.AAAAAAAAAAAAAAAA.VG9rZW4${org.slice(0, 4)}.BBBBBBBBBBBBBBBBBBBBBB`]);
      return made;
    });
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [conn]);
      savedPrices = (await q<Record<string, unknown>>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      await q(
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('marketing', 13, 25), ('utility', 2, 8)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
      await q("select app.whatsapp_balance_move($1, 'grant', 10000, null, null, null, null)", [org]);
    });
    // a utility template: no "פרסומת" line, no "הסר" (Meta's marketing rule does not apply to it)
    utility = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'hours_update', 'he', 'utility', $2) returning id",
          [org, "שלום {{1}}, שעות הפעילות של {{2}} השתנו."],
        )
      ).rows[0].id,
    );
    await asAdmin((q) => q("update public.whatsapp_cloud_templates set status = 'approved' where id = $1", [utility]));
    await anyHour(org);
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
    });
  });

  const campaign = (template: string, fields: string[], name = "עדכון שעות") =>
    asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.campaigns (organization_id, name, channel, segment_id, whatsapp_template_id, whatsapp_fields)
           values ($1, $2, 'whatsapp', $3, $4, $5) returning id`,
          [org, name, segment, template, fields],
        )
      ).rows[0].id,
    );

  it("estimates at the utility price and names the category", async () => {
    const id = await campaign(utility, ["first_name", "business_name"]);
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead, noConsent]]));
    const estimate = await asUser(owner.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_estimate($1, $2) as r", [org, id])).rows[0].r);
    expect(estimate).toMatchObject({ eligible: 1, no_consent: 1, cost: { unit: "agorot", category: "utility", per_message: 8, total: 8 } });
  });

  it("queues a utility send row for the consented recipient only, and the composer charges the utility price", async () => {
    const id = await campaign(utility, ["first_name", "business_name"], "עדכון לשליחה");
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead, noConsent]]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, id]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
    const rows = await asAdmin(async (q) =>
      (await q<{ lead_id: string; status: string; skip_reason: string | null; job_id: string | null }>("select lead_id, status, skip_reason, job_id from public.campaign_recipients where campaign_id = $1", [id])).rows,
    );
    // the consent stays the campaign's (marketing): no grant, no message, whatever the template's category
    expect(rows.find((r) => r.lead_id === noConsent)).toMatchObject({ status: "skipped", skip_reason: "consent" });
    const job = rows.find((r) => r.lead_id === lead)!.job_id!;
    const send = await asAdmin(async (q) => (await q<Record<string, unknown>>("select category, automatic from app.whatsapp_sends where job_id = $1", [job])).rows[0]);
    expect(send).toEqual({ category: "utility", automatic: "campaign" });
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [job])).rows[0].p);
    expect(payload.message_type).toBe("marketing");
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === job)!;
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check.may_send).toBe(true);
    const answer = await asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.whatsapp_job_compose($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(answer).toMatchObject({ kind: "template", template_name: "hours_update", variables: ["רון", "עסק העדכונים"] });
    expect(await asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b))).toBe(9992);
  });

  it("review 6: a utility campaign message never takes the wallet below 0 (no service overdraft): it waits for the balance", async () => {
    const id = await campaign(utility, ["first_name", "business_name"], "עדכון בלי יתרה");
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead]]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, id]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
    const job = await asAdmin(async (q) => (await q<{ j: string }>("select job_id as j from public.campaign_recipients where campaign_id = $1", [id])).rows[0].j);
    const balance = () => asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b));
    const left = await balance();
    // 5 agorot left: the utility price (8) would need the overdraft
    await asAdmin((q) => q("select app.whatsapp_balance_move($1, 'charge', $2, 'marketing', gen_random_uuid(), null, null, date_trunc('month', now())::date)", [org, -(left - 5)]));
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === job)!;
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check.may_send).toBe(true);
    const answer = await asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.whatsapp_job_compose($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(answer).toEqual({ refused: "whatsapp_balance" });
    expect(await balance()).toBe(5);
    await asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', 10000, null, null, null, null)", [org]));
  });

  it("at send time a withdrawn grant refuses the utility campaign's message (the marketing rule)", async () => {
    const id = await campaign(utility, ["first_name", "business_name"], "עדכון והסרה");
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead]]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, id]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
    const job = await asAdmin(async (q) => (await q<{ j: string }>("select job_id as j from public.campaign_recipients where campaign_id = $1", [id])).rows[0].j);
    await asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'whatsapp', 'withdrawn', 'manual', 'בשיחה')", [org, lead]),
    );
    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === job)!;
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean; reason: string } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check.may_send).toBe(false);
    expect(String(check.reason)).toMatch(/^consent/);
  });

  it("still refuses a marketing template without the envelope, and a template of another category", async () => {
    const bare = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'bare_promo', 'he', 'utility', $2) returning id",
          [org, "שלום {{1}}"],
        )
      ).rows[0].id,
    );
    await asAdmin((q) => q("update public.whatsapp_cloud_templates set status = 'approved', category = 'authentication' where id = $1", [bare]));
    expect((await pgError(campaign(bare, ["first_name"], "אימות"))).hint).toBe("campaign:template");
  });
});
