import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own
const KEY = "test-consent-key";

const allow = (org: string, features: Record<string, boolean>) =>
  asAdmin((q) =>
    q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [
      org,
      JSON.stringify(features),
    ]),
  );

const template = (org: string, channel: string, type: string, body = "פרסומת: שלום {שם פרטי}") =>
  asAdmin(
    async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.message_templates (organization_id, name, channel, message_type, subject, body)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [org, `t-${Math.random().toString(36).slice(2, 10)}`, channel, type, channel === "email" ? "מבצע" : null, body],
        )
      ).rows[0].id,
  );

const consent = (org: string, lead: string, channel: string, state: "granted" | "withdrawn") =>
  asAdmin((q) =>
    q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, $3, $4, 'manual', 'בשיחה')", [org, lead, channel, state]),
  );

/**
 * CMP-01 / MSG-08: a campaign is drafted by owners, admins and managers, its recipients are prepared from a segment and judged
 * again in the database, the estimate counts only addresses a marketing message may reach (no opt-out, a recorded grant),
 * and only an owner or admin approves it, against the count they saw.
 */
describe("campaigns (CMP-01)", () => {
  let owner: U, manager: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let segment: string, otherSegment: string;
  let leadGranted: string, leadNoEmail: string, leadNoConsent: string, leadManager: string, leadOutside: string;
  let tpl: string;

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cmp-owner");
    org = await createOrg(owner.id, "עסק הקמפיינים");
    manager = await addMember(org, owner.id, "manager", "cmp-manager");
    member = await addMember(org, owner.id, "member", "cmp-member");
    outsider = await createUser("cmp-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await allow(org, { segments: true });
    await allow(otherOrg, { segments: true });
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    leadGranted = await insertLead(owner.id, org, { full_name: "דנה מסכימה", email: "dana@example.test", owner_id: owner.id });
    leadNoEmail = await insertLead(owner.id, org, { full_name: "בלי אימייל", owner_id: owner.id });
    leadNoConsent = await insertLead(owner.id, org, { full_name: "בלי הסכמה", email: "no@example.test", owner_id: owner.id });
    leadManager = await insertLead(manager.id, org, { full_name: "של המנהל", email: "m@example.test", owner_id: manager.id });
    leadOutside = await insertLead(outsider.id, otherOrg, { full_name: "זר", email: "x@example.test" });
    await consent(org, leadGranted, "email", "granted");
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'כולם') returning id", [org])).rows[0].id,
    );
    for (const lead of [leadGranted, leadNoEmail, leadNoConsent, leadManager]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, lead]));
    }
    otherSegment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'ריק') returning id", [org])).rows[0].id,
    );
    tpl = await template(org, "email", "marketing");
  });

  const newCampaign = (who: U, fields: Record<string, unknown> = {}) =>
    asUser(who.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: org, name: "מבצע קיץ", channel: "email", segment_id: segment, message_template_id: tpl, ...fields };
      const cols = Object.keys(row);
      return (
        await q<{ id: string }>(`insert into public.campaigns (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))
      ).rows[0].id;
    });
  const prepare = (who: U, campaign: string, ids: string[], first = true, last = true) =>
    asUser(who.id, async (q) => (await q<{ r: { added: number; total: number } }>("select public.campaign_set_recipients($1, $2, $3::uuid[], $4, $5) as r", [org, campaign, ids, first, last])).rows[0].r);
  const estimate = (who: U, campaign: string) =>
    asUser(who.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_estimate($1, $2) as r", [org, campaign])).rows[0].r);

  it("needs the plan key `campaigns`, off in every plan", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'campaigns')::boolean as on from public.plans")).rows);
    expect(plans.length).toBeGreaterThan(0);
    for (const p of plans) expect(p.on, p.key).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'campaigns')::boolean as v")).rows[0].v)).toBe(false);
    expect((await pgError(newCampaign(owner))).hint).toBe("feature:campaigns");
    await allow(org, { campaigns: true });
    expect(await newCampaign(owner)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("takes only a marketing template of its own channel", async () => {
    const service = await template(org, "email", "requested_document", "שלום {שם פרטי}");
    expect((await pgError(newCampaign(owner, { message_template_id: service }))).hint).toBe("campaign:template");
    const sms = await template(org, "sms", "marketing");
    expect((await pgError(newCampaign(owner, { message_template_id: sms }))).hint).toBe("campaign:template");
    // a WhatsApp template on an email campaign is refused by the shape
    expect((await pgError(newCampaign(owner, { channel: "email", whatsapp_fields: ["first_name"] }))).code).toBe("23514");
    // and the status is the server's: no client column grant
    expect((await pgError(asUser(owner.id, (q) => q("update public.campaigns set status = 'approved' where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("prepares recipients judged again in the database: the segment's members the caller reads, of this business only", async () => {
    const id = await newCampaign(manager, { name: "של המנהל" });
    // the manager reads only his own lead (visibility 'own'); another business's lead and a non-member are dropped
    const r = await prepare(manager, id, [leadGranted, leadManager, leadOutside]);
    expect(r).toEqual({ added: 1, total: 1 });
    const id2 = await newCampaign(owner, { name: "של הבעלים" });
    expect(await prepare(owner, id2, [leadGranted, leadNoEmail], true, false)).toEqual({ added: 2, total: 2 });
    expect(await prepare(owner, id2, [leadNoConsent, leadManager, leadOutside], false, true)).toEqual({ added: 2, total: 4 });
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select recipient_count as n from public.campaigns where id = $1", [id2])).rows[0].n)).toBe(4);
    // a new preparation marks the old rows removed (never a delete)
    expect(await prepare(owner, id2, [leadGranted])).toEqual({ added: 1, total: 1 });
    expect(await asAdmin((q) => count(q, "select 1 from public.campaign_recipients where campaign_id = $1 and status = 'removed'", [id2]))).toBe(3);
    // a static segment's members only
    await asUser(owner.id, (q) => q("update public.campaigns set segment_id = $2 where id = $1", [id2, otherSegment]));
    expect(await prepare(owner, id2, [leadGranted])).toEqual({ added: 0, total: 0 });
    // members and viewers neither prepare nor read recipients
    expect((await pgError(prepare(member, id2, [leadGranted]))).code).toBe("42501");
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.campaign_recipients where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id2, Array(1001).fill(leadGranted)]))))).toMatchObject({ hint: "campaign:too_many" });
  });

  it("estimates only addresses a marketing message may reach, and the email cap", async () => {
    const id = await newCampaign(owner, { name: "להערכה" });
    await prepare(owner, id, [leadGranted, leadNoEmail, leadNoConsent, leadManager]);
    const e = await estimate(owner, id);
    expect(e).toMatchObject({ recipients: 4, eligible: 1, no_address: 1, no_consent: 2, channel: "email" });
    expect(e.cost).toMatchObject({ unit: "emails", total: 1 });
    // an opt-out stays out
    await consent(org, leadNoConsent, "email", "withdrawn");
    expect(await estimate(owner, id)).toMatchObject({ eligible: 1, no_consent: 2 });
    // without the key nothing can be checked: fail closed
    await asAdmin((q) => q("delete from app.settings where key = 'consent_hash_key'"));
    try {
      expect(await estimate(owner, id)).toMatchObject({ eligible: 0 });
    } finally {
      await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    }
    expect((await pgError(estimate(member, id))).code).toBe("42501");
  });

  it("is approved only by an owner or admin, against the count they saw; then nobody changes it; cancel ends it", async () => {
    const id = await newCampaign(manager, { name: "לאישור" });
    expect((await pgError(asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 5)", [org, id]))))).toMatchObject({ hint: "campaign:not_prepared" });
    await prepare(owner, id, [leadGranted, leadNoConsent]);
    expect((await pgError(asUser(manager.id, (q) => q("select public.campaign_approve($1, $2, 5)", [org, id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 0)", [org, id]))))).toMatchObject({ hint: "campaign:estimate_changed" });
    const approved = await asUser(owner.id, async (q) => (await q<{ r: { eligible: number } }>("select public.campaign_approve($1, $2, 1) as r", [org, id])).rows[0].r);
    expect(approved.eligible).toBe(1);
    const row = await asAdmin(async (q) => (await q<{ status: string; approved_by: string; estimate: { eligible: number } }>("select status, approved_by, estimate from public.campaigns where id = $1", [id])).rows[0]);
    expect(row).toMatchObject({ status: "approved", approved_by: owner.id, estimate: { eligible: 1 } });
    // an approved campaign is changed or deleted by nobody but the server
    expect(await asUser(manager.id, async (q) => (await q("update public.campaigns set name = 'x' where id = $1", [id])).rowCount)).toBe(0);
    expect(await asUser(owner.id, async (q) => (await q("delete from public.campaigns where id = $1", [id])).rowCount)).toBe(0);
    // the audit log keeps the approval
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where entity_id = $1 and changes -> 'status' is not null", [id]))).toBeGreaterThan(0);
    const cancelled = await asUser(owner.id, async (q) => (await q<{ r: { recipients: number } }>("select public.campaign_cancel($1, $2) as r", [org, id])).rows[0].r);
    expect(cancelled.recipients).toBe(2);
    expect(await asAdmin((q) => count(q, "select 1 from public.campaign_recipients where campaign_id = $1 and status = 'cancelled'", [id]))).toBe(2);
    expect((await pgError(asUser(owner.id, (q) => q("select public.campaign_cancel($1, $2)", [org, id]))))).toMatchObject({ hint: "campaign:not_cancellable" });
  });

  it("drops the preparation when who or what is sent changes", async () => {
    const id = await newCampaign(owner, { name: "לשינוי" });
    await prepare(owner, id, [leadGranted]);
    await asUser(owner.id, (q) => q("update public.campaigns set message_template_id = $2 where id = $1", [id, tpl]));
    expect(await asAdmin(async (q) => (await q<{ p: string | null }>("select recipients_prepared_at as p from public.campaigns where id = $1", [id])).rows[0].p)).not.toBeNull();
    await asUser(owner.id, (q) => q("update public.campaigns set segment_id = $2 where id = $1", [id, otherSegment]));
    expect(await asAdmin(async (q) => (await q<{ p: string | null }>("select recipients_prepared_at as p from public.campaigns where id = $1", [id])).rows[0].p)).toBeNull();
    // the outsider sees nothing of it
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.campaigns where id = $1", [id]))).toBe(0);
    expect((await pgError(asUser(outsider.id, (q) => q("select public.campaign_estimate($1, $2)", [org, id])))).code).toBe("42501");
  });
});
