import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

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

type Claimed = { id: string; lease: string; payload: Record<string, unknown> };

const anyHour = (org: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days)
       values ($1, '00:00', '24:00', false)
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [org],
    );
    await q("update app.message_send_rate set sent = 0 where organization_id = $1", [org]);
    await q("update app.message_system_rate set sent = 0");
  });

/**
 * CMP-02: an approved campaign is sent through the existing queue by the sweep, in bounded batches; every recipient's
 * address and consent are judged again when queued; the send check refuses a job of a cancelled campaign; cancel refuses
 * the waiting jobs.
 */
describe("campaign sending (CMP-02)", () => {
  let owner: U;
  let org: string;
  let segment: string, tpl: string;
  let leads: string[];
  let noEmail: string, noConsent: string;

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cmps-owner");
    org = await createOrg(owner.id, "עסק השליחה");
    await allow(org, { segments: true, campaigns: true });
    leads = [];
    for (let i = 0; i < 3; i++) {
      const lead = await insertLead(owner.id, org, { full_name: `נמען ${i}`, email: `r${i}@example.test`, owner_id: owner.id });
      await consent(org, lead, "email", "granted");
      leads.push(lead);
    }
    noEmail = await insertLead(owner.id, org, { full_name: "בלי אימייל", owner_id: owner.id });
    noConsent = await insertLead(owner.id, org, { full_name: "בלי הסכמה", email: "nc@example.test", owner_id: owner.id });
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'נמענים') returning id", [org])).rows[0].id,
    );
    for (const lead of [...leads, noEmail, noConsent]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, lead]));
    }
    tpl = await template(org, "email", "marketing");
    await anyHour(org);
  });

  const approved = async (name: string, extra: Record<string, unknown> = {}) => {
    const id = await asUser(owner.id, async (q) => {
      const row: Record<string, unknown> = { organization_id: org, name, channel: "email", segment_id: segment, message_template_id: tpl, ...extra };
      const cols = Object.keys(row);
      return (await q<{ id: string }>(`insert into public.campaigns (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(row))).rows[0].id;
    });
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [...leads, noEmail, noConsent]]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 3)", [org, id]));
    return id;
  };
  const sweep = (settings: Record<string, string> = {}) =>
    asAdmin(async (q) => {
      for (const [k, v] of Object.entries(settings)) await q("select set_config($1, $2, true)", [k, v]);
      return (await q<{ n: number }>("select app.run_campaigns(20000) as n")).rows[0].n;
    });
  const recipients = (campaign: string) =>
    asAdmin(async (q) => (await q<{ lead_id: string; status: string; skip_reason: string | null; job_id: string | null }>("select lead_id, status, skip_reason, job_id from public.campaign_recipients where campaign_id = $1 and status <> 'removed'", [campaign])).rows);

  it("queues the eligible recipients in bounded batches through message.send, ids only, and skips the rest with a code", async () => {
    const id = await approved("שליחה בקבוצות");
    // one recipient a run: the pace holds (a transaction may only lower it)
    expect(await sweep({ "app.campaign_batch_size": "1" })).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.campaigns where id = $1", [id])).rows[0].s)).toBe("sending");
    await sweep();
    const rows = await recipients(id);
    expect(rows.filter((r) => r.status === "queued")).toHaveLength(3);
    expect(rows.find((r) => r.lead_id === noEmail)).toMatchObject({ status: "skipped", skip_reason: "no_address" });
    expect(rows.find((r) => r.lead_id === noConsent)).toMatchObject({ status: "skipped", skip_reason: "consent" });
    // done only once no message of it waits in the queue
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.campaigns where id = $1", [id])).rows[0].s)).toBe("sending");
    await asAdmin((q) => q("update app.jobs set status = 'done' where id in (select job_id from public.campaign_recipients where campaign_id = $1)", [id]));
    await sweep();
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.campaigns where id = $1", [id])).rows[0].s)).toBe("done");
    const job = rows.find((r) => r.status === "queued")!.job_id!;
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [job])).rows[0].p);
    expect(Object.keys(payload).sort()).toEqual(["campaign_id", "campaign_recipient_id", "channel", "lead_id", "message_type", "template_id"]);
    expect(payload).toMatchObject({ channel: "email", message_type: "marketing", template_id: tpl, campaign_id: id });
  });

  it("waits for the send time, a writable business and the sending pause", async () => {
    const later = await approved("מאוחר יותר", { scheduled_at: new Date(Date.now() + 3600_000).toISOString() });
    await sweep();
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from public.campaigns where id = $1", [later])).rows[0].s)).toBe("approved");
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set paused = true, reason = 'בדיקה'", [org]),
    );
    try {
      const paused = await approved("בזמן עצירה");
      await sweep();
      expect((await recipients(paused)).every((r) => r.status === "pending")).toBe(true);
    } finally {
      await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    }
  });

  it("refuses at the send check a job of a cancelled campaign, and cancel refuses the waiting jobs", async () => {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    const id = await approved("לביטול");
    await sweep();
    const claimed = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const mine = claimed.filter((j) => j.payload.campaign_id === id);
    expect(mine).toHaveLength(3);
    // while sending, the campaign's own check passes (the queue's later checks may still hold it, e.g. the rate)
    const first = await asService(async (q) => (await q<{ r: { may_send: boolean; reason?: string } }>("select public.job_message_may_send($1, $2) as r", [mine[0].id, mine[0].lease])).rows[0].r);
    expect(["campaign_cancelled", "campaign_changed", "campaign_recipient_gone", "campaign_gone"]).not.toContain(first.reason);
    // hand two back to the queue, cancel, and check the third at the send check
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null where id = any($1::uuid[])", [[mine[1].id, mine[2].id]]));
    const third = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const held = third.find((j) => j.id === mine[2].id)!;
    await asAdmin((q) => q("update app.jobs set status = 'queued', lease_id = null, locked_until = null where id = $1", [mine[1].id]));
    const cancelled = await asUser(owner.id, async (q) => (await q<{ r: { jobs: number } }>("select public.campaign_cancel($1, $2) as r", [org, id])).rows[0].r);
    // the job a worker holds is left alone by the cancel
    expect(cancelled.jobs).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ e: string; s: string }>("select last_error as e, status as s from app.jobs where id = $1", [mine[1].id])).rows[0])).toEqual({ e: "refused:campaign_cancelled", s: "refused" });
    const answer = await asService(async (q) => (await q<{ r: { may_send: boolean; reason: string } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(answer).toMatchObject({ may_send: false, reason: "campaign_cancelled" });
  });

  it("refuses a recipient row that no longer names the job, and a payload that is not a campaign's shape", async () => {
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    const id = await approved("שורה שהשתנתה");
    await sweep();
    const claimed = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const job = claimed.find((j) => j.payload.campaign_id === id)!;
    await asAdmin((q) => q("update public.campaign_recipients set status = 'cancelled', job_id = null, queued_at = null where job_id = $1", [job.id]));
    const answer = await asService(async (q) => (await q<{ r: { may_send: boolean; reason: string } }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r);
    expect(answer).toMatchObject({ may_send: false, reason: "campaign_recipient_gone" });
    // the payload: both ids or neither, marketing only
    for (const payload of [
      { channel: "email", message_type: "marketing", lead_id: leads[0], campaign_id: id },
      { channel: "email", message_type: "collection", lead_id: leads[0], campaign_id: id, campaign_recipient_id: id },
      { channel: "email", message_type: "marketing", lead_id: leads[0], campaign_id: id, campaign_recipient_id: id, reply_to_user_id: owner.id },
    ]) {
      expect((await pgError(asAdmin((q) => q("select app.enqueue_job($1, 'message.send', $2::jsonb, null)", [org, JSON.stringify(payload)]))))).toMatchObject({ hint: "job:payload" });
    }
  });
});

/**
 * WA-07 (bulk part): a WhatsApp campaign sends an approved marketing Cloud template through the same queue: one job with ids
 * only and one send row marked automatic 'campaign' with the values filled from the campaign's fields; the unchanged composer
 * judges it as a template send and charges the wallet.
 */
describe("WhatsApp campaign (WA-07)", () => {
  let owner: U;
  let org: string;
  let lead: string, noConsent: string;
  let segment: string, tpl: string;
  let savedPrices: Record<string, unknown>[] = [];

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cmpw-owner");
    org = await createOrg(owner.id, "עסק הוואטסאפ");
    await allow(org, { segments: true, campaigns: true, whatsapp_inbox: true });
    lead = await insertLead(owner.id, org, { full_name: "דנה כהן", phone: "0521234001", owner_id: owner.id });
    noConsent = await insertLead(owner.id, org, { full_name: "בלי הסכמה", phone: "0521234002", owner_id: owner.id });
    await consent(org, lead, "whatsapp", "granted");
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'ווטסאפ') returning id", [org])).rows[0].id,
    );
    for (const l of [lead, noConsent]) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, l]));
    }
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(300000000000 + (process.pid % 100000))],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, `ps1.1.AAAAAAAAAAAAAAAA.VG9rZW4${org.slice(0, 4)}.BBBBBBBBBBBBBBBBBBBBBB`]);
      return made;
    });
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [conn]);
      savedPrices = (await q<Record<string, unknown>>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      await q(
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('marketing', 50, 50)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
      await q("select app.whatsapp_balance_move($1, 'grant', 10000, null, null, null, null)", [org]);
    });
    tpl = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'promo_spring', 'he', 'marketing', $2) returning id",
          [org, 'פרסומת: שלום {{1}}, מבצע אביב ב{{2}}. להסרה השיבו "הסר"'],
        )
      ).rows[0].id,
    );
    await asAdmin((q) => q("update public.whatsapp_cloud_templates set status = 'approved' where id = $1", [tpl]));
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

  it("queues the consented recipient with a campaign send row and the composer sends the template with its values", async () => {
    const id = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.campaigns (organization_id, name, channel, segment_id, whatsapp_template_id, whatsapp_fields)
           values ($1, 'אביב', 'whatsapp', $2, $3, $4) returning id`,
          [org, segment, tpl, ["first_name", "business_name"]],
        )
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead, noConsent]]));
    const estimate = await asUser(owner.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_estimate($1, $2) as r", [org, id])).rows[0].r);
    expect(estimate).toMatchObject({ eligible: 1 });
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, id]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')"));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
    const rows = await asAdmin(async (q) =>
      (await q<{ lead_id: string; status: string; skip_reason: string | null; job_id: string | null }>("select lead_id, status, skip_reason, job_id from public.campaign_recipients where campaign_id = $1", [id])).rows,
    );
    expect(rows.find((r) => r.lead_id === noConsent)).toMatchObject({ status: "skipped", skip_reason: "consent" });
    const job = rows.find((r) => r.lead_id === lead)!.job_id!;
    expect(job).toBeTruthy();
    const send = await asAdmin(async (q) =>
      (await q<Record<string, unknown>>("select kind, category, automatic, sent_by, variables, template_id from app.whatsapp_sends where job_id = $1", [job])).rows[0],
    );
    expect(send).toEqual({ kind: "template", category: "marketing", automatic: "campaign", sent_by: null, variables: ["דנה", "עסק הוואטסאפ"], template_id: tpl });
    const payload = await asAdmin(async (q) => (await q<{ p: Record<string, unknown> }>("select payload as p from app.jobs where id = $1", [job])).rows[0].p);
    expect(Object.keys(payload).sort()).toEqual(["campaign_id", "campaign_recipient_id", "channel", "lead_id", "message_type"]);

    const claimed = await asService(async (q) => (await q<{ r: { id: string; lease: string }[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const held = claimed.find((j) => j.id === job)!;
    expect(held).toBeDefined();
    const check = await asService(async (q) => (await q<{ r: { may_send: boolean } }>("select public.job_message_may_send($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(check.may_send).toBe(true);
    const answer = await asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.whatsapp_job_compose($1, $2) as r", [held.id, held.lease])).rows[0].r);
    expect(answer).toMatchObject({ kind: "template", template_name: "promo_spring", variables: ["דנה", "עסק הוואטסאפ"] });
    expect(await asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0].b))).toBe(9950);
  });

  it("skips WhatsApp recipients while the business cannot send WhatsApp", async () => {
    const id = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.campaigns (organization_id, name, channel, segment_id, whatsapp_template_id, whatsapp_fields)
           values ($1, 'בלי ארנק', 'whatsapp', $2, $3, $4) returning id`,
          [org, segment, tpl, ["first_name", "business_name"]],
        )
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, [lead]]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 1)", [org, id]));
    await allow(org, { segments: true, campaigns: true, whatsapp_inbox: false });
    try {
      await asAdmin((q) => q("select app.run_campaigns(20000)"));
      expect(await asAdmin(async (q) => (await q<{ s: string; r: string }>("select status as s, skip_reason as r from public.campaign_recipients where campaign_id = $1", [id])).rows[0])).toEqual({
        s: "skipped",
        r: "whatsapp_unavailable",
      });
    } finally {
      await allow(org, { segments: true, campaigns: true, whatsapp_inbox: true });
    }
  });
});

/**
 * CMP-03: the campaign report, counts only, for the campaign's readers: queued, sent, delivered, failed (with the queue's
 * codes), skipped (with their codes), unsubscribed after the message, and the won deals of recipients within the window.
 */
describe("campaign report (CMP-03)", () => {
  let owner: U, member: U, manager: U;
  let org: string;
  let leads: string[];
  let segment: string, tpl: string, id: string;

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("cmpr-owner");
    org = await createOrg(owner.id, "עסק הדוח");
    member = await addMember(org, owner.id, "member", "cmpr-member");
    manager = await addMember(org, owner.id, "manager", "cmpr-manager");
    await allow(org, { segments: true, campaigns: true });
    leads = [];
    for (let i = 0; i < 4; i++) {
      const lead = await insertLead(owner.id, org, { full_name: `נמען דוח ${i}`, email: `rep${i}@example.test`, owner_id: owner.id });
      if (i < 3) await consent(org, lead, "email", "granted");
      leads.push(lead);
    }
    segment = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.segments (organization_id, object_type, kind, name) values ($1, 'lead', 'static', 'דוח') returning id", [org])).rows[0].id,
    );
    for (const l of leads) {
      await asUser(owner.id, (q) => q("insert into public.segment_members (organization_id, segment_id, lead_id) values ($1, $2, $3)", [org, segment, l]));
    }
    tpl = await template(org, "email", "marketing");
    await anyHour(org);
    id = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.campaigns (organization_id, name, channel, segment_id, message_template_id, attribution_days) values ($1, 'דוח', 'email', $2, $3, 14) returning id",
          [org, segment, tpl],
        )
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.campaign_set_recipients($1, $2, $3::uuid[], true, true)", [org, id, leads]));
    await asUser(owner.id, (q) => q("select public.campaign_approve($1, $2, 3)", [org, id]));
    await asAdmin((q) => q("select app.run_campaigns(20000)"));
  });

  const report = (who: U) =>
    asUser(who.id, async (q) => (await q<{ r: Record<string, unknown> }>("select public.campaign_report($1, $2) as r", [org, id])).rows[0].r);

  it("counts what happened to each message, the opt-outs after it and the won deals of its recipients", async () => {
    const jobs = await asAdmin(async (q) =>
      (await q<{ lead_id: string; job_id: string }>("select lead_id, job_id from public.campaign_recipients where campaign_id = $1 and status = 'queued' order by lead_id", [id])).rows,
    );
    expect(jobs).toHaveLength(3);
    // one delivered, one failed at the provider, one refused by the queue
    await asAdmin(async (q) => {
      await q(
        `insert into public.messages (organization_id, lead_id, channel, direction, status, job_id, provider, sent_at)
         values ($1, $2, 'email', 'outbound', 'delivered', $3, 'fake', now()), ($1, $4, 'email', 'outbound', 'failed', $5, 'fake', now())`,
        [org, jobs[0].lead_id, jobs[0].job_id, jobs[1].lead_id, jobs[1].job_id],
      );
      await q("update app.jobs set status = 'done' where id = any($1::uuid[])", [[jobs[0].job_id, jobs[1].job_id]]);
      await q("update app.jobs set status = 'refused', last_error = 'refused:consent_suppressed' where id = $1", [jobs[2].job_id]);
    });
    // the delivered recipient unsubscribed afterwards; a won deal of the first recipient's conversion inside the window
    await asAdmin(async (q) => {
      await q(
        "insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'withdrawn', 'unsubscribe', 'קישור הסרה')",
        [org, jobs[0].lead_id],
      );
    });
    const deal = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.deals (organization_id, name, amount_agorot, pipeline_id, stage_id)
           select $1, 'עסקה מהקמפיין', 50000, s.pipeline_id, s.id from public.stages s
            where s.organization_id = $1 and s.kind = 'open' order by s.position limit 1 returning id`,
          [org],
        )
      ).rows[0].id,
    );
    await asAdmin(async (q) => {
      await q(
        `update public.deals d set stage_id = s.id from public.stages s
          where d.id = $1 and s.organization_id = d.organization_id and s.pipeline_id = d.pipeline_id and s.kind = 'won'`,
        [deal],
      );
      await q("update public.leads set converted_deal_id = $2 where id = $1", [jobs[0].lead_id, deal]);
    });
    const r = await report(owner);
    expect(r).toMatchObject({
      allowed: true,
      found: true,
      tracked: false,
      opened: null,
      clicked: null,
      unsubscribed: 1,
      won_deals: 1,
      revenue_agorot: 50000,
      attribution_days: 14,
    });
    expect(r.counts).toMatchObject({
      recipients: 4,
      queued: 3,
      skipped: 1,
      sent: 1,
      delivered: 1,
      failed: 2,
      waiting: 0,
      skipped_by: { consent: 1 },
      refused_by: { consent_suppressed: 1 },
    });
    // a manager reads it; a member gets nothing, and an outsider's business is not reachable
    expect((await report(manager)).allowed).toBe(true);
    expect(await report(member)).toEqual({ allowed: false });
    expect(await asUser(member.id, async (q) => (await q<{ r: unknown }>("select app.campaign_send_counts($1, $2) as r", [org, id])).rows[0].r)).toBeNull();
  });
});
