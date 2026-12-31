import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, defaultPipeline, insertLead, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;
const MD5_SQL = `md5(p.prosrc || '|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_function_identity_arguments(p.oid))`;

// ADS-02..ADS-05 (owner (781) א): the worker's four service_role calls and the helpers that decide what leaves the system.
// A change to any of them needs a fresh independent review against answer (55)'s conditions: ids and codes only in the
// queue, only hashed identifiers, the lead id or click id, the event name, time and value go to a platform, never a name.
const REVIEWED_MD5: Record<string, string> = {
  "public.ad_event_claim": "6af8022755a9271bddfface7a80c2168",
  "public.ad_event_record": "f1423c0b9fb54b36edee8dea8728b7a9",
  "public.ad_spend_claim": "6996f5485f0ea5da423ea4bd69a5d57a",
  "public.ad_spend_record": "62f56447fc166ee7cea7bdb3237e4778",
};
const REVIEWED_HELPER_MD5: Record<string, string> = {
  "app.ad_account": "388681e0a20e365d24d6a561d58e1a5c",
  "app.ad_account_taken": "d6b4e2b8b7b18a73be659a85ce4dd876",
  "app.ad_conversions_on": "4cefceec8e1e7ac9a9421c86f641c48c",
  "app.ad_account_verify": "b19995e083d5e17332ae9121f16f69f5",
  "app.ad_events_lead_converted": "749910186732ae5e09b66f9d8c83b7b9",
  "app.sweep_ad_jobs": "4da24eef6ccd2b8029f374ee215d2fe0",
  "app.ad_event_queue": "7bd63e5c8b1997d30cf03e2f8e56c187",
  // 022040 (rechecked: only the Google age line changed, the click is app.lead_gclid_arrived_at; needs a fresh review)
  "app.ad_event_refusal": "1b24f2c5d467c764b52c000aba5a1728",
  // 022040: when the lead's current click id arrived, and the deal's events re-queued for the kept lead of a merge
  "app.lead_gclid_arrived_at": "dbddd42622631e39d8f023edf15bab44",
  // rechecked after the review of bed1da17 (delta review of 35dc7cc1): a platform whose identifier the duplicate held too is skipped (never a second event under a new id)
  "app.ad_events_merge_requeue": "738109823d8a8fb5278db0edf6836d12",
  // rechecked after the review of bed1da17 (delta review of 35dc7cc1): the arrival row (a cleared click id keeps the row with no gclid) and the merge's carry of it
  "app.lead_gclid_arrival_note": "3a5c8278e52934ae1874af11f2dd0def",
  "app.merge_lead_gclid_arrival": "ea7ed2329c55181ea70efc82fe7cd22c",
  "app.ad_events_deal": "ead372fb12a95a2f08d0a6c042faab10",
  "app.ad_events_lead": "bee89bd9a77655a0ddcd67c9cd369025",
  "app.ad_job": "52ba2ea9fa77323663d0b7432bcfc0e6",
  "app.ad_provider_usable": "0f831a362f6257dbbe4329c5dbd697d3",
  "app.ad_spend_refusal": "a5086b210f10d121200a0f08ad0ae0b4",
  "app.ad_spend_rows_ok": "ca395ee22a46c6cbbbc569308ae1180f",
  "app.queue_ad_spend_pulls": "601171da4a6b5addcf4ed873d8fb94f9",
};

describe("ad platforms: conversion events and the spend pull (ADS-02..ADS-05)", () => {
  let owner: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let metaConn: string, googleConn: string;
  let stages: { id: string; kind: string }[];
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);

  const setting = (on: boolean) =>
    asAdmin((q) =>
      on
        ? q("insert into app.settings (key, value) values ('ads_fake', 'on') on conflict (key) do update set value = excluded.value")
        : q("update app.settings set value = 'off' where key = 'ads_fake'"),
    );
  const connect = async (who: U, o: string, provider: string, external: string) =>
    asUser(who.id, async (q) => {
      const id = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, $2, $3, 'חשבון מודעות', '{}') returning id",
          [o, provider, external],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, id, envelope(`QWRz${o.slice(0, 4)}`)]);
      return id;
    });
  const events = (lead: string) =>
    asAdmin(
      async (q) =>
        (
          await q<Answer>(
            "select id, platform, trigger_kind, event_name, deal_id, state, code, job_id from app.ad_events where lead_id = $1 order by created_at, platform, trigger_kind",
            [lead],
          )
        ).rows,
    );
  const job = (id: unknown) => asAdmin(async (q) => (await q<Answer>("select kind, payload, status, organization_id from app.jobs where id = $1", [id])).rows[0]);
  const lease = (jobId: unknown, attempts?: number) =>
    asAdmin(
      async (q) =>
        (
          await q<{ lease: string }>(
            `update app.jobs set status = 'running', attempts = coalesce($2, attempts + 1), lease_id = gen_random_uuid(),
                    locked_until = now() + interval '5 minutes', started_at = now()
              where id = $1 returning lease_id as lease`,
            [jobId, attempts ?? null],
          )
        ).rows[0].lease,
    );
  const call = (fn: string, ...args: unknown[]) =>
    asService(
      async (q) => (await q<{ r: Answer }>(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args)).rows[0].r,
    );
  const mapping = (platform: string, kind: string, event: string, target: { status_id?: string; stage_id?: string } = {}) =>
    asUser(owner.id, async (q) =>
      q(
        "insert into public.ad_event_mappings (organization_id, platform, trigger_kind, status_id, stage_id, event_name) values ($1, $2, $3, $4, $5, $6)",
        [org, platform, kind, target.status_id ?? null, target.stage_id ?? null, event],
      ),
    );
  const leadWith = async (fields: Record<string, unknown>, ids: { meta?: string; gclid?: string }) => {
    const id = await insertLead(owner.id, org, fields);
    await asAdmin((q) => q("update public.leads set meta_lead_id = $2, gclid = $3 where id = $1", [id, ids.meta ?? null, ids.gclid ?? null]));
    return id;
  };
  // owner (792) ב: an event goes out only with a recorded marketing grant of the person
  const grant = (lead: string, channel = "email") =>
    asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, $3, 'granted', 'manual', 'בשיחה')", [org, lead, channel]),
    );
  const statusOf = (kind: string) =>
    asAdmin(
      async (q) =>
        (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = $2 order by position limit 1", [org, kind]))
          .rows[0].id,
    );

  beforeAll(async () => {
    owner = await createUser("ads-owner");
    org = await createOrg(owner.id, "עסק המודעות");
    member = await addMember(org, owner.id, "member", "ads-member");
    viewer = await addMember(org, owner.id, "viewer", "ads-viewer");
    outsider = await createUser("ads-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    for (const o of [org, otherOrg]) {
      await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": true}' where organization_id = $1`, [o]));
    }
    await setting(true);
    metaConn = await connect(owner, org, "meta_ads", "1234567890123");
    googleConn = await connect(owner, org, "google_ads", "1234567890");
    stages = (await defaultPipeline(org)).stages;
    await asUser(owner.id, (q) => q("insert into public.ad_platform_settings (organization_id, conversions_on, spend_on) values ($1, true, true)", [org]));
  });

  it("the worker's functions and their helpers are the reviewed ones; only the server role calls the four", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; definer: boolean; config: string[] | null; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5_SQL} as md5, p.prosecdef as definer, p.proconfig as config,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('ad_event_claim', 'ad_event_record', 'ad_spend_claim', 'ad_spend_record')
              order by 1`,
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    for (const row of rows) {
      expect(row, row.name).toMatchObject({ definer: true, config: ['search_path=""'], anon: false, authenticated: false, service: true });
    }
    const helpers = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; anon: boolean; authenticated: boolean; service: boolean }>(
            `select n.nspname || '.' || p.proname as name, ${MD5_SQL} as md5,
                    has_function_privilege('anon', p.oid, 'execute') as anon,
                    has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
                    has_function_privilege('service_role', p.oid, 'execute') as service
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'app' and p.proname = any($1)
              order by 1`,
            [Object.keys(REVIEWED_HELPER_MD5).map((k) => k.slice(4))],
          )
        ).rows,
    );
    expect(Object.fromEntries(helpers.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_HELPER_MD5);
    for (const row of helpers) expect(row, row.name).toMatchObject({ anon: false, authenticated: false, service: false });
    // the job kinds and their payloads: ids only
    const ok = (kind: string, payload: unknown) =>
      asAdmin(async (q) => (await q<{ ok: boolean }>("select app.job_payload_ok($1, $2) as ok", [kind, JSON.stringify(payload)])).rows[0].ok);
    const id = "00000000-0000-4000-8000-000000000001";
    expect(await ok("ads.event", { event_id: id })).toBe(true);
    expect(await ok("ads.event", { event_id: id, email: "x@example.test" })).toBe(false);
    expect(await ok("ads.event", { event_id: "x" })).toBe(false);
    expect(await ok("ads.spend", { pull_id: id })).toBe(true);
    expect(await ok("ads.spend", { pull_id: id, day: "2026-12-01" })).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ k: string[] }>("select app.job_kinds() as k")).rows[0].k)).toEqual(
      expect.arrayContaining(["ads.event", "ads.spend"]),
    );
    // members read no app table
    for (const t of ["app.ad_events", "app.ad_spend_pulls"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`select * from ${t}`)))).code, t).toBe("42501");
    }
  });

  it("connecting an account: digits only, one per platform, the plan key; never another business's", async () => {
    const add = (provider: string, external: string, who: U = owner, o = org) =>
      pgError(asUser(who.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, $2, $3, 'x', '{}')", [o, provider, external])));
    expect((await add("google_ads", "123-456-7890")).hint).toBe("integration:ad_account");
    expect((await add("meta_ads", "act_12")).hint).toBe("integration:ad_account");
    expect((await add("meta_ads", "999")).hint).toBe("integration:ads_one");
    // a member, or an outsider, gets RLS's plain refusal and learns nothing of the plan
    expect((await add("google_ads", "1234567891", member)).code).toBe("42501");
    expect((await add("google_ads", "1234567891", outsider)).code).toBe("42501");
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": false}' where organization_id = $1`, [otherOrg]));
    try {
      expect((await add("meta_ads", "77", outsider, otherOrg)).hint).toBe("feature:ad_platforms");
      // without the key the switches cannot be turned on
      expect(
        (await pgError(asUser(outsider.id, (q) => q("insert into public.ad_platform_settings (organization_id, conversions_on) values ($1, true)", [otherOrg])))).hint,
      ).toBe("feature:ad_platforms");
      // but a row with both off is allowed
      await asUser(outsider.id, (q) => q("insert into public.ad_platform_settings (organization_id) values ($1)", [otherOrg]));
    } finally {
      await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": true}' where organization_id = $1`, [otherOrg]));
    }
  });

  it("mappings: a target is required, 50 at most, the key gates adding; a status of another business is refused", async () => {
    expect((await pgError(mapping("meta", "lead_status", "Qualified"))).hint).toBe("ad_mapping:target");
    const foreignStatus = await asAdmin(
      async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 limit 1", [otherOrg])).rows[0].id,
    );
    expect((await pgError(mapping("meta", "lead_status", "Qualified", { status_id: foreignStatus }))).code).toBe("23503");
    expect((await pgError(mapping("meta", "deal_won", "bad name!"))).code).toBe("23514");
  });

  it("a lead with Meta's lead id moving into a mapped status queues one event, ids only; the claim sends hashes, never names", async () => {
    const qualified = await statusOf("open");
    const other = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            "select id from public.lead_statuses where organization_id = $1 and kind = 'open' and id <> $2 order by position limit 1",
            [org, qualified],
          )
        ).rows[0]?.id,
    );
    expect(other).toBeTruthy();
    await mapping("meta", "lead_status", "Qualified", { status_id: other });
    const lead = await leadWith({ full_name: "דנה כהן", email: " Dana@Example.TEST ", phone: "050-1234567" }, { meta: `ml${next()}` });
    expect(await events(lead)).toEqual([]);
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, other]));
    const [ev] = await events(lead);
    expect(ev).toMatchObject({ platform: "meta", trigger_kind: "lead_status", event_name: "Qualified", state: "queued", deal_id: null });
    expect(await job(ev.job_id)).toEqual({ kind: "ads.event", payload: { event_id: ev.id }, status: "queued", organization_id: org });
    // once: back and forth again queues nothing new
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualified]));
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, other]));
    expect(await events(lead)).toHaveLength(1);

    const l = await lease(ev.job_id);
    expect(await call("ad_event_claim", ev.job_id, "00000000-0000-4000-8000-000000000000")).toEqual({ refused: "stale" });
    expect((await pgError(asUser(owner.id, (q) => q("select public.ad_event_claim($1, $2)", [ev.job_id, l])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.ad_event_record($1, $2, 'sent')", [ev.job_id, l])))).code).toBe("42501");
    // owner (792) ב: no recorded marketing grant = refused
    const noGrant = await leadWith({ email: `nogrant${next()}@example.test` }, { meta: `ml${next()}` });
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [noGrant, other]));
    const [ng] = await events(noGrant);
    expect(await call("ad_event_claim", ng.job_id, await lease(ng.job_id))).toEqual({ refused: "no_consent" });
    await grant(lead, "sms");
    const answer = await call("ad_event_claim", ev.job_id, l);
    expect(Object.keys(answer).sort()).toEqual(
      [
        "currency",
        "event_id",
        "event_name",
        "event_time",
        "external_id",
        "identifier",
        "integration_id",
        "platform",
        "secret",
        "stage",
        "value_agorot",
      ].sort(),
    );
    const hashes = await asAdmin(
      async (q) =>
        (
          await q<{ e: string; p: string }>(
            "select encode(sha256(convert_to('dana@example.test', 'UTF8')), 'hex') as e, encode(sha256(convert_to(ltrim(phone_e164, '+'), 'UTF8')), 'hex') as p from public.leads where id = $1",
            [lead],
          )
        ).rows[0],
    );
    // owner (791) ב: never an email or a phone, not even hashed
    expect(JSON.stringify(answer)).not.toContain(hashes.e);
    expect(JSON.stringify(answer)).not.toContain(hashes.p);
    expect(answer).toMatchObject({
      platform: "meta",
      event_name: "Qualified",
      value_agorot: null,
      stage: null,
      external_id: "1234567890123",
      integration_id: metaConn,
    });
    expect(String(answer.identifier)).toMatch(/^ml\d+$/);
    expect(String(answer.secret)).toMatch(/^ps1\./);
    expect(JSON.stringify(answer)).not.toContain("דנה");
    expect(JSON.stringify(answer)).not.toContain("Example");
    expect(await call("ad_event_record", ev.job_id, l, "sent")).toEqual({ status: "sent" });
    expect(await call("ad_event_record", ev.job_id, l, "sent")).toEqual({ status: "finished" });
    expect((await events(lead))[0]).toMatchObject({ state: "sent", code: null });
  });

  it("ADS-05: a disqualified lead goes with the fixed stage code; a lead without an identifier queues nothing", async () => {
    await mapping("meta", "lead_disqualified", "Disqualified");
    const dq = await statusOf("disqualified");
    const reason = await asAdmin(
      async (q) => (await q<{ name: string }>("select name from public.disqualify_reasons where organization_id = $1 and is_active order by position limit 1", [org])).rows[0].name,
    );
    const lead = await leadWith({ email: `dq${next()}@example.test` }, { meta: `ml${next()}` });
    await grant(lead);
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2, disqualify_reason = $3 where id = $1", [lead, dq, reason]));
    const [ev] = await events(lead);
    expect(ev).toMatchObject({ trigger_kind: "lead_disqualified", event_name: "Disqualified", state: "queued" });
    const l = await lease(ev.job_id);
    // the fixed code, never the business's reason text
    const disqualifiedAnswer = await call("ad_event_claim", ev.job_id, l);
    expect(disqualifiedAnswer).toMatchObject({ stage: "disqualified" });
    expect(disqualifiedAnswer).not.toHaveProperty("email_sha256");
    expect(JSON.stringify(disqualifiedAnswer)).not.toContain(reason);
    // a retry that is not the last keeps it queued; the last ends it failed
    expect(await call("ad_event_record", ev.job_id, l, "retry")).toEqual({ status: "retry" });
    const l2 = await lease(ev.job_id, 5);
    await call("ad_event_claim", ev.job_id, l2);
    expect(await call("ad_event_record", ev.job_id, l, "failed")).toEqual({ refused: "stale" });
    expect(await call("ad_event_record", ev.job_id, l2, "retry")).toEqual({ status: "failed", code: "provider" });

    const plain = await insertLead(owner.id, org, {});
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2, disqualify_reason = $3 where id = $1", [plain, dq, reason]));
    expect(await events(plain)).toEqual([]);
  });

  it("ADS-03: a converted deal won is reported to Google with the deal's amount; an outside refusal code is kept as provider", async () => {
    await mapping("google", "deal_won", "Purchase");
    const lead = await leadWith({ email: `won${next()}@example.test` }, { gclid: `Cj0K${next()}` });
    await grant(lead);
    const converted = await asUser(
      owner.id,
      async (q) => (await q<{ r: { deal_id: string } }>("select public.convert_lead($1, true, 'עסקה', 125000) as r", [lead])).rows[0].r,
    );
    expect(await events(lead)).toEqual([]);
    const won = stages.find((s) => s.kind === "won")!.id;
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [converted.deal_id, won]));
    const [ev] = await events(lead);
    expect(ev).toMatchObject({ platform: "google", trigger_kind: "deal_won", deal_id: converted.deal_id, state: "queued" });
    const l = await lease(ev.job_id);
    const answer = await call("ad_event_claim", ev.job_id, l);
    expect(answer).toMatchObject({ platform: "google", event_name: "Purchase", value_agorot: 125000, currency: "ILS", external_id: "1234567890", integration_id: googleConn });
    expect(String(answer.identifier)).toMatch(/^Cj0K/);
    expect(await call("ad_event_record", ev.job_id, l, "failed", "Bad Code!")).toEqual({ status: "failed", code: "provider" });
  });

  it("the claim judges again: the switch, the provider, the mapping, consent and age refuse and are recorded", async () => {
    const qualifiedMap = await asAdmin(
      async (q) => (await q<{ id: string; status_id: string }>("select id, status_id from public.ad_event_mappings where organization_id = $1 and trigger_kind = 'lead_status'", [org])).rows[0],
    );
    const fresh = async (fields: Record<string, unknown> = {}) => {
      const lead = await leadWith(fields, { meta: `ml${next()}` });
      await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualifiedMap.status_id]));
      const [ev] = await events(lead);
      return { lead, ev, l: await lease(ev.job_id) };
    };

    let t = await fresh();
    await setting(false);
    try {
      expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "no_provider" });
    } finally {
      await setting(true);
    }
    expect((await events(t.lead))[0]).toMatchObject({ state: "refused", code: "no_provider" });

    t = await fresh();
    await asUser(owner.id, (q) => q("update public.ad_event_mappings set is_active = false where id = $1", [qualifiedMap.id]));
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "mapping_off" });
    await asUser(owner.id, (q) => q("update public.ad_event_mappings set is_active = true where id = $1", [qualifiedMap.id]));

    // an address on the business's blocklist: the person is never reported
    t = await fresh({ email: `blocked${next()}@example.test` });
    const email = await asAdmin(async (q) => (await q<{ e: string }>("select email as e from public.leads where id = $1", [t.lead])).rows[0].e);
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'all', $2, 'complaint')", [org, [email]]));
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "consent" });

    // Meta takes an event up to 7 days late
    t = await fresh();
    await asAdmin((q) => q("update app.ad_events set occurred_at = now() - interval '8 days' where id = $1", [t.ev.id]));
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "stale_event" });

    // the switch off: nothing new is queued, a queued one is refused
    t = await fresh();
    await asUser(owner.id, (q) => q("update public.ad_platform_settings set conversions_on = false where organization_id = $1", [org]));
    try {
      expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "off" });
      const lead = await leadWith({}, { meta: `ml${next()}` });
      await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualifiedMap.status_id]));
      expect(await events(lead)).toEqual([]);
    } finally {
      await asUser(owner.id, (q) => q("update public.ad_platform_settings set conversions_on = true where organization_id = $1", [org]));
    }

    // a job of another business never reaches this business's event
    t = await fresh();
    const foreign = await asAdmin(
      async (q) =>
        (await q<{ id: string }>("insert into app.jobs (organization_id, kind, payload) values ($1, 'ads.event', $2) returning id", [otherOrg, JSON.stringify({ event_id: t.ev.id })]))
          .rows[0].id,
    );
    const fl = await lease(foreign);
    expect(await call("ad_event_claim", foreign, fl)).toEqual({ refused: "gone" });
    expect((await events(t.lead))[0]).toMatchObject({ state: "queued" });
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null where id = $1", [foreign]));
  });

  it("ADS-04: the last 7 days are pulled while a worker asks; a failure waits and is tried again; D-1..D-3 are pulled again and replaced", async () => {
    const seen = (on: boolean) =>
      asAdmin((q) =>
        q(
          "insert into app.job_kind_seen (kind, last_claimed_at) values ('ads.spend', $1) on conflict (kind) do update set last_claimed_at = excluded.last_claimed_at",
          [on ? new Date() : null],
        ),
      );
    const queue = () => asAdmin(async (q) => (await q<{ n: number }>("select app.queue_ad_spend_pulls(200, 0) as n")).rows[0].n);
    const pulls = (back?: number) =>
      asAdmin(
        async (q) =>
          (
            await q<Answer>(
              `select p.id, p.platform, p.state, p.code, p.job_id, p.rows_kept, (current_date - p.day) as back
                 from app.ad_spend_pulls p join public.organizations o on o.id = p.organization_id
                where p.organization_id = $1 and ($2::int is null or p.day = (now() at time zone app.intake_zone(o.timezone))::date - $2::int)
                order by p.platform, p.day desc, p.created_at`,
              [org, back ?? null],
            )
          ).rows,
      );
    await seen(false);
    expect(await queue()).toBe(0);
    expect(await pulls()).toEqual([]);
    await seen(true);
    // the last 7 days of each account
    expect(await queue()).toBe(14);
    expect(await pulls()).toHaveLength(14);
    // one queued pull of a day at a time
    expect(await queue()).toBe(0);
    const [google, meta] = await pulls(1);
    expect([google.platform, meta.platform]).toEqual(["google", "meta"]);
    expect(await job(google.job_id)).toMatchObject({ kind: "ads.spend", payload: { pull_id: google.id } });
    const l = await lease(google.job_id);
    const answer = await call("ad_spend_claim", google.job_id, l);
    expect(Object.keys(answer).sort()).toEqual(["day", "external_id", "integration_id", "platform", "pull_id", "secret"]);
    // malformed rows are never kept; the day waits an hour before it is tried again
    expect(await call("ad_spend_record", google.job_id, l, "pulled", JSON.stringify([{ campaign_ref: "a b", campaign_name: "x", cost_agorot: 1 }]))).toEqual({
      status: "failed",
      code: "invalid_rows",
    });
    expect(await queue()).toBe(0);
    await asAdmin((q) => q("update app.ad_spend_pulls set done_at = now() - interval '61 minutes' where id = $1", [google.id]));
    expect(await queue()).toBe(1);
    // a second failure waits 2 hours
    const [, retried] = await pulls(1);
    expect(retried).toMatchObject({ platform: "google", state: "queued" });
    const lr = await lease(retried.job_id);
    await call("ad_spend_claim", retried.job_id, lr);
    expect(await call("ad_spend_record", retried.job_id, lr, "failed", null, "unavailable")).toEqual({ status: "failed", code: "unavailable" });
    await asAdmin((q) => q("update app.ad_spend_pulls set done_at = now() - interval '61 minutes' where id = $1", [retried.id]));
    expect(await queue()).toBe(0);
    await asAdmin((q) => q("update app.ad_spend_pulls set done_at = now() - interval '180 minutes' where id = $1", [google.id]));
    await asAdmin((q) => q("update app.ad_spend_pulls set done_at = now() - interval '121 minutes' where id = $1", [retried.id]));
    expect(await queue()).toBe(1);

    const lm = await lease(meta.job_id);
    await call("ad_spend_claim", meta.job_id, lm);
    const rows = [
      { campaign_ref: "c-1", campaign_name: "חורף", cost_agorot: 12000 },
      { campaign_ref: "c-2", campaign_name: "קיץ", cost_agorot: 500 },
    ];
    expect(await call("ad_spend_record", meta.job_id, lm, "pulled", JSON.stringify(rows))).toEqual({ status: "done", rows: 2 });
    // the platform answered with the connection's own token: the account is proven
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select verified_at is not null as v from public.integrations where id = $1", [metaConn])).rows[0].v)).toBe(true);
    const spend = () =>
      asAdmin(async (q) => (await q<Answer>("select campaign_ref, campaign_name, cost_agorot from public.ad_spend_days where organization_id = $1 and platform = 'meta' order by campaign_ref", [org])).rows);
    expect(await spend()).toEqual([
      { campaign_ref: "c-1", campaign_name: "חורף", cost_agorot: "12000" },
      { campaign_ref: "c-2", campaign_name: "קיץ", cost_agorot: "500" },
    ]);
    // done today: D-1 is not pulled again today
    expect(await queue()).toBe(0);
    // the next business day D-1 is D-2: pulled again, and the new answer replaces the day (c-2 is gone: 0)
    await asAdmin((q) => q("update app.ad_spend_pulls set created_at = created_at - interval '1 day', done_at = done_at - interval '1 day' where id = $1", [meta.id]));
    expect(await queue()).toBe(1);
    // rows of earlier connections (deleted, integration_id null) on the same day: another account's row is never zeroed,
    // a row of the SAME ad account (account_ref kept) is replaced like the connection's own
    await asAdmin((q) =>
      q(
        `insert into public.ad_spend_days (organization_id, platform, integration_id, account_ref, day, campaign_ref, campaign_name, cost_agorot)
         select organization_id, platform, null::uuid, '999', day, 'old-1', 'ישן', 700 from app.ad_spend_pulls where id = $1
         union all
         select organization_id, platform, null, '1234567890123', day, 'old-2', 'ישן של החשבון', 300 from app.ad_spend_pulls where id = $1`,
        [meta.id],
      ),
    );
    const again = (await pulls(1)).filter((p) => p.platform === "meta" && p.state === "queued")[0];
    const la = await lease(again.job_id);
    await call("ad_spend_claim", again.job_id, la);
    expect(await call("ad_spend_record", again.job_id, la, "pulled", JSON.stringify([rows[0]]))).toEqual({ status: "done", rows: 1 });
    expect(await spend()).toEqual([
      { campaign_ref: "c-1", campaign_name: "חורף", cost_agorot: "12000" },
      { campaign_ref: "c-2", campaign_name: "קיץ", cost_agorot: "0" },
      { campaign_ref: "old-1", campaign_name: "ישן", cost_agorot: "700" },
      { campaign_ref: "old-2", campaign_name: "ישן של החשבון", cost_agorot: "0" },
    ]);
    // an older day done once is never pulled again
    const [, meta5] = await pulls(5);
    const l5 = await lease(meta5.job_id);
    await call("ad_spend_claim", meta5.job_id, l5);
    expect(await call("ad_spend_record", meta5.job_id, l5, "pulled", "[]")).toEqual({ status: "done", rows: 0 });
    await asAdmin((q) => q("update app.ad_spend_pulls set created_at = created_at - interval '1 day', done_at = done_at - interval '1 day' where id = $1", [meta5.id]));
    expect(await queue()).toBe(0);
    // the sweep ends a pull whose job ended without it, so its day can be pulled again
    const [, meta6] = await pulls(6);
    await asAdmin((q) => q("update app.jobs set status = 'dead' where id = $1", [meta6.job_id]));
    await asAdmin((q) => q("update app.ad_spend_pulls set created_at = now() - interval '2 hours' where id = $1", [meta6.id]));
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.sweep_ad_jobs() as n")).rows[0].n)).toBeGreaterThanOrEqual(1);
    expect((await pulls(6))[1]).toMatchObject({ state: "failed", code: "job_ended" });

    // the owner reads it; a member and a viewer never (a cost)
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [org]))).toBe(4);
    expect(await asUser(member.id, (q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [org]))).toBe(0);
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [org]))).toBe(0);

    const summary = await asUser(owner.id, async (q) => (await q<{ r: Answer }>("select public.ad_platform_summary($1) as r", [org])).rows[0].r);
    expect(summary).toHaveProperty("events");
    expect((await pgError(asUser(member.id, (q) => q("select public.ad_platform_summary($1)", [org])))).code).toBe("42501");
  });

  it("the report is for owners and admins with the key; it counts leads by campaign and costs from the pulled spend", async () => {
    await leadWith({ campaign: "חורף" }, {});
    const report = (who: U) =>
      asUser(who.id, async (q) =>
        (await q<{ r: Answer }>("select public.report_ad_performance($1, now() - interval '30 days', now() + interval '1 day') as r", [org])).rows[0].r,
      );
    expect(await report(member)).toEqual({ allowed: false });
    expect(await report(outsider)).toEqual({ allowed: false });
    const r = await report(owner);
    expect(r).toMatchObject({ has_account: true });
    const winter = (r.by_campaign as Answer[]).find((c) => c.campaign === "חורף");
    expect(winter).toBeTruthy();
    expect(Number(winter!.leads)).toBeGreaterThanOrEqual(1);
    expect(Number(winter!.cost)).toBe(12000);
    // owner (793) ג: the business picks the statuses that count as relevant; another business's status is refused
    const foreign = await asAdmin(
      async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 limit 1", [otherOrg])).rows[0].id,
    );
    expect(
      (await pgError(asUser(owner.id, (q) => q("update public.ad_platform_settings set relevant_status_ids = $2 where organization_id = $1", [org, [foreign]])))).hint,
    ).toBe("ads:relevant_status");
    // a member changes nothing (the update policy is owners' and admins')
    expect(await asUser(member.id, async (q) => (await q("update public.ad_platform_settings set relevant_status_ids = '{}' where organization_id = $1 returning id", [org])).rowCount)).toBe(0);
    const relevantStatus = await statusOf("open");
    await leadWith({ campaign: "חורף", status_id: relevantStatus }, {});
    const winterRelevant = async () => Number(((await report(owner)).by_campaign as Answer[]).find((c) => c.campaign === "חורף")!.relevant);
    const before = await winterRelevant();
    await asUser(owner.id, (q) => q("update public.ad_platform_settings set relevant_status_ids = $2 where organization_id = $1", [org, [relevantStatus]]));
    try {
      const winterLeads = await asAdmin((q) =>
        count(q, "select 1 from public.leads where organization_id = $1 and campaign = 'חורף' and status_id = $2 and deleted_at is null", [org, relevantStatus]),
      );
      expect(await winterRelevant()).toBe(winterLeads);
      expect(winterLeads).toBeGreaterThan(before);
    } finally {
      await asUser(owner.id, (q) => q("update public.ad_platform_settings set relevant_status_ids = '{}' where organization_id = $1", [org]));
    }
    expect(await winterRelevant()).toBe(before);
    // the export is logged for owners and admins only
    expect((await pgError(asUser(member.id, (q) => q("select public.log_export($1, 'report', 'ad_performance', 1, 'csv')", [org])))).code).toBe("42501");
  });

  it("a conversion queues the deal's events: its current stage, and won when converted straight into a won stage, once", async () => {
    const firstOpen = stages.find((s) => s.kind === "open")!.id;
    const won = stages.find((s) => s.kind === "won")!.id;
    await mapping("google", "deal_stage", "Opportunity", { stage_id: firstOpen });
    // convert_lead makes the deal in the first open stage before it links the lead
    const lead = await leadWith({}, { gclid: `Cj0K${next()}` });
    const converted = await asUser(
      owner.id,
      async (q) => (await q<{ r: { deal_id: string } }>("select public.convert_lead($1, true, 'עסקה', 90000) as r", [lead])).rows[0].r,
    );
    expect(await events(lead)).toEqual([expect.objectContaining({ platform: "google", trigger_kind: "deal_stage", deal_id: converted.deal_id, state: "queued" })]);

    // a deal already won, linked by a conversion: the won event once, never again on a later move back to won
    const pipeline = await asAdmin(async (q) => (await q<{ id: string }>("select pipeline_id as id from public.stages where id = $1", [won])).rows[0].id);
    const lead2 = await leadWith({}, { gclid: `Cj0K${next()}` });
    // the deal made and linked in one transaction, as a conversion does
    const deal = await asAdmin(async (q) => {
      const id = (
        await q<{ id: string }>(
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot, owner_id) values ($1, 'זכייה ישירה', $2, $3, 50000, $4) returning id",
          [org, pipeline, won, owner.id],
        )
      ).rows[0].id;
      await q("update public.leads set converted_deal_id = $2, converted_at = now() where id = $1", [lead2, id]);
      return id;
    });
    const after = await events(lead2);
    expect(after.map((e) => e.trigger_kind)).toEqual(["deal_won"]);
    expect(after[0]).toMatchObject({ deal_id: deal, event_name: "Purchase" });
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, firstOpen]));
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [deal, won]));
    const settled = await events(lead2);
    expect(settled.filter((e) => e.trigger_kind === "deal_won")).toHaveLength(1);
    expect(settled.filter((e) => e.trigger_kind === "deal_stage")).toHaveLength(1);

    // a link to an OLDER deal (a merge, a hand fix) queues nothing: its moves were the deal's own, long ago
    const oldDeal = await asUser(
      owner.id,
      async (q) =>
        (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה ישנה', $2, $3) returning id", [org, pipeline, won]))
          .rows[0].id,
    );
    const lead3 = await leadWith({}, { gclid: `Cj0K${next()}` });
    await asAdmin((q) => q("update public.leads set converted_deal_id = $2, converted_at = now() where id = $1", [lead3, oldDeal]));
    expect(await events(lead3)).toEqual([]);

    // the deal's event judges the contact the lead became: an opt-out on the contact refuses, the lead's own addresses clean
    const lead4 = await leadWith({ phone: `050-79${String(next()).slice(-5)}` }, { gclid: `Cj0K${next()}` });
    const c4 = await asUser(
      owner.id,
      async (q) => (await q<{ r: { deal_id: string; contact_id: string } }>("select public.convert_lead($1, true, 'עסקה', 1000) as r", [lead4])).rows[0].r,
    );
    const [ev4] = await events(lead4);
    expect(ev4).toMatchObject({ trigger_kind: "deal_stage", deal_id: c4.deal_id });
    const other4 = `050-71${String(next()).slice(-5)}`;
    await asUser(owner.id, (q) => q("update public.contacts set phone = $2 where id = $1", [c4.contact_id, other4]));
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'sms', 'withdrawn', 'manual', 'ביקש')", [org, c4.contact_id]),
    );
    const l4 = await lease(ev4.job_id);
    expect(await call("ad_event_claim", ev4.job_id, l4)).toEqual({ refused: "consent" });

    // owner (792) ב: a grant recorded on the contact the lead became counts for the deal's event
    const lead5 = await leadWith({ email: `c5${next()}@example.test` }, { gclid: `Cj0K${next()}` });
    const c5 = await asUser(
      owner.id,
      async (q) => (await q<{ r: { deal_id: string; contact_id: string } }>("select public.convert_lead($1, true, 'עסקה', 1000) as r", [lead5])).rows[0].r,
    );
    const [ev5] = await events(lead5);
    expect(await call("ad_event_claim", ev5.job_id, await lease(ev5.job_id))).toEqual({ refused: "no_consent" });
    await asAdmin((q) => q("update app.ad_events set state = 'queued', code = null, done_at = null where id = $1", [ev5.id]));
    // the contact's own (different) address, so only the contact's grant can make it count
    await asUser(owner.id, (q) => q("update public.contacts set email = $2 where id = $1", [c5.contact_id, `c5-contact${next()}@example.test`]));
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, c5.contact_id]),
    );
    expect(await call("ad_event_claim", ev5.job_id, await lease(ev5.job_id))).toMatchObject({ platform: "google" });

    // a grant counts only from the same person: the deal's contact, a different person, does not make it go
    const lead6 = await leadWith({ email: `c6${next()}@example.test` }, { gclid: `Cj0K${next()}` });
    const c6 = await asUser(
      owner.id,
      async (q) => (await q<{ r: { deal_id: string; contact_id: string } }>("select public.convert_lead($1, true, 'עסקה', 1000) as r", [lead6])).rows[0].r,
    );
    const [ev6] = await events(lead6);
    const otherPerson = await asUser(
      owner.id,
      async (q) =>
        (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, email) values ($1, 'אחר', $2) returning id", [org, `someone${next()}@example.test`]))
          .rows[0].id,
    );
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, otherPerson]),
    );
    await asUser(owner.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [c6.deal_id, otherPerson]));
    expect(await call("ad_event_claim", ev6.job_id, await lease(ev6.job_id))).toEqual({ refused: "no_consent" });
  });

  it("a lead's own status event judges the contact it was converted into: an opt-out there refuses", async () => {
    const qualified = await asAdmin(
      async (q) => (await q<{ status_id: string }>("select status_id from public.ad_event_mappings where organization_id = $1 and trigger_kind = 'lead_status'", [org])).rows[0].status_id,
    );
    const lead = await leadWith({ email: `c7${next()}@example.test` }, { meta: `ml${next()}` });
    await grant(lead);
    const conv = await asUser(
      owner.id,
      async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false, null, 0) as r", [lead])).rows[0].r,
    );
    await asUser(owner.id, (q) => q("update public.contacts set email = $2 where id = $1", [conv.contact_id, `c7-contact${next()}@example.test`]));
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'withdrawn', 'manual', 'ביקש')", [org, conv.contact_id]),
    );
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualified]));
    const [ev] = await events(lead);
    expect(ev).toMatchObject({ trigger_kind: "lead_status", deal_id: null });
    expect(await call("ad_event_claim", ev.job_id, await lease(ev.job_id))).toEqual({ refused: "consent" });

  });

  it("consent: a phone blocklisted on 'phone' or a withdrawn consent on the record (also without any address) refuses", async () => {
    const qualified = await asAdmin(
      async (q) => (await q<{ status_id: string }>("select status_id from public.ad_event_mappings where organization_id = $1 and trigger_kind = 'lead_status'", [org])).rows[0].status_id,
    );
    const fresh = async (fields: Record<string, unknown> = {}) => {
      const lead = await leadWith(fields, { meta: `ml${next()}` });
      await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualified]));
      const [ev] = await events(lead);
      return { lead, ev, l: await lease(ev.job_id) };
    };
    const phone = `050-77${String(next()).slice(-5)}`;
    let t = await fresh({ phone });
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'phone', $2, 'complaint')", [org, [phone]]));
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "consent" });

    // owner (792) ב: no address, so no recorded grant: never sent
    t = await fresh();
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "no_consent" });
    // a recorded grant on any channel of the person counts
    t = await fresh({ phone: `050-76${String(next()).slice(-5)}` });
    await grant(t.lead, "whatsapp");
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toMatchObject({ platform: "meta" });
    // an opt-out still blocks, even beside a grant on another channel
    t = await fresh({ phone: `050-75${String(next()).slice(-5)}`, email: `both${next()}@example.test` });
    await grant(t.lead, "email");
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'sms', 'withdrawn', 'manual', 'ביקש')", [org, t.lead]),
    );
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "consent" });
    // an opt-out written while the lead had a phone stays on the record after the phone is cleared
    t = await fresh({ phone: `050-78${String(next()).slice(-5)}` });
    await asUser(owner.id, (q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'whatsapp', 'withdrawn', 'manual', 'ביקש')", [org, t.lead]),
    );
    await asAdmin((q) => q("update public.leads set phone = null where id = $1", [t.lead]));
    expect(await call("ad_event_claim", t.ev.job_id, t.l)).toEqual({ refused: "consent" });
  });

  it("sensitive mode (PRV-05): nothing is queued, a queued event is refused, the switch and mappings cannot be turned on", async () => {
    const qualified = await asAdmin(
      async (q) => (await q<{ status_id: string }>("select status_id from public.ad_event_mappings where organization_id = $1 and trigger_kind = 'lead_status'", [org])).rows[0].status_id,
    );
    const lead = await leadWith({}, { meta: `ml${next()}` });
    await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [lead, qualified]));
    const [ev] = await events(lead);
    const l = await lease(ev.job_id);
    const sensitive = (on: boolean) =>
      asAdmin((q) =>
        q(
          "insert into public.org_privacy_settings (organization_id, sensitive_mode) values ($1, $2) on conflict (organization_id) do update set sensitive_mode = excluded.sensitive_mode",
          [org, on],
        ),
      );
    await sensitive(true);
    try {
      expect(await call("ad_event_claim", ev.job_id, l)).toEqual({ refused: "sensitive_mode" });
      const other = await leadWith({}, { meta: `ml${next()}` });
      await asUser(owner.id, (q) => q("update public.leads set status_id = $2 where id = $1", [other, qualified]));
      expect(await events(other)).toEqual([]);
      expect((await pgError(mapping("google", "lead_disqualified", "Lost"))).hint).toBe("ads:sensitive_mode");
      await asUser(owner.id, (q) => q("update public.ad_platform_settings set conversions_on = false where organization_id = $1", [org]));
      expect(
        (await pgError(asUser(owner.id, (q) => q("update public.ad_platform_settings set conversions_on = true where organization_id = $1", [org])))).hint,
      ).toBe("ads:sensitive_mode");
      // the spend pull has no personal data and is not paused
      expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.queue_ad_spend_pulls(200, 0) as n")).rows[0].n)).toBeGreaterThanOrEqual(0);
    } finally {
      await sensitive(false);
      await asUser(owner.id, (q) => q("update public.ad_platform_settings set conversions_on = true where organization_id = $1", [org]));
    }
  });

  it("an account is bound to one business: verified by a successful call, then refused to another business", async () => {
    // the meta account was proven by the spend pull above
    expect((await pgError(connect(outsider, otherOrg, "meta_ads", "1234567890123"))).hint).toBe("ads:account_taken");
    // an unverified claim of the google account is allowed, until the owner's business proves it
    const otherGoogle = await connect(outsider, otherOrg, "google_ads", "1234567890");
    expect(await asAdmin(async (q) => (await q<{ a: string | null }>("select app.ad_account($1, 'google') as a", [otherOrg])).rows[0].a)).toBe(otherGoogle);
    await asAdmin((q) => q("select app.ad_account_verify($1, $2)", [org, googleConn]));
    const states = await asAdmin(
      async (q) =>
        (await q<{ id: string; verified: boolean; code: string | null }>("select id, verified_at is not null as verified, last_error_code as code from public.integrations where id in ($1, $2)", [googleConn, otherGoogle]))
          .rows,
    );
    expect(Object.fromEntries(states.map((r) => [r.id, r.verified]))).toEqual({ [googleConn]: true, [otherGoogle]: false });
    // the other business's connection neither sends nor pulls, and losing the race marks it
    expect(await asAdmin(async (q) => (await q<{ a: string | null }>("select app.ad_account($1, 'google') as a", [otherOrg])).rows[0].a)).toBeNull();
    await asAdmin((q) => q("select app.ad_account_verify($1, $2)", [otherOrg, otherGoogle]));
    expect(
      await asAdmin(async (q) => (await q<Answer>("select verified_at, last_error_code from public.integrations where id = $1", [otherGoogle])).rows[0]),
    ).toEqual({ verified_at: null, last_error_code: "account_taken" });
    // switching it off and on again is refused while the account is verified elsewhere
    await asUser(outsider.id, (q) => q("update public.integrations set status = 'disconnected' where id = $1", [otherGoogle]));
    expect((await pgError(asUser(outsider.id, (q) => q("update public.integrations set status = 'connected' where id = $1", [otherGoogle])))).hint).toBe(
      "ads:account_taken",
    );
    // the screen's badge: the business's own connection ids whose account another business holds verified
    const taken = (who: U, o: string) => asUser(who.id, async (q) => (await q<{ r: string[] }>("select public.ad_accounts_taken($1) as r", [o])).rows[0].r);
    // switched off, it shows nothing
    expect(await taken(outsider, otherOrg)).toEqual([]);
    expect(await taken(owner, org)).toEqual([]);
    expect((await pgError(taken(member, org))).code).toBe("42501");
    expect((await pgError(taken(outsider, org))).code).toBe("42501");
    // live again by the server (as if never switched off): the pull skips it, and its record refuses `connection`
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.integrations set status = 'connected' where id = $1", [otherGoogle]);
    });
    expect(await taken(outsider, otherOrg)).toEqual([otherGoogle]);
    await asUser(outsider.id, (q) => q("update public.ad_platform_settings set spend_on = true where organization_id = $1", [otherOrg]));
    await asAdmin((q) => q("select app.queue_ad_spend_pulls(200, 0)"));
    expect(await asAdmin((q) => count(q, "select 1 from app.ad_spend_pulls where organization_id = $1", [otherOrg]))).toBe(0);
    const pull = await asAdmin(async (q) => {
      const p = (
        await q<{ id: string }>("insert into app.ad_spend_pulls (organization_id, integration_id, platform, day) values ($1, $2, 'google', current_date - 1) returning id", [
          otherOrg,
          otherGoogle,
        ])
      ).rows[0].id;
      const j = (await q<{ id: string }>("insert into app.jobs (organization_id, kind, payload) values ($1, 'ads.spend', $2) returning id", [otherOrg, JSON.stringify({ pull_id: p })]))
        .rows[0].id;
      await q("update app.ad_spend_pulls set job_id = $2 where id = $1", [p, j]);
      return { p, j };
    });
    const lp = await lease(pull.j);
    expect(await call("ad_spend_record", pull.j, lp, "pulled", JSON.stringify([{ campaign_ref: "x-1", campaign_name: "x", cost_agorot: 5 }]))).toEqual({
      status: "failed",
      code: "connection",
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.ad_spend_days where organization_id = $1", [otherOrg]))).toBe(0);
    await asAdmin((q) => q("update app.jobs set status = 'refused', lease_id = null, locked_until = null where id = $1", [pull.j]));
  });

  it("the connect screen counts 5 tries per person in 10 minutes, only for owners and admins of a writable business", async () => {
    const tryIt = (who: U, o = org) => pgError(asUser(who.id, (q) => q("select public.ad_account_connect_try($1)", [o])));
    expect((await tryIt(member)).code).toBe("42501");
    expect((await tryIt(outsider)).code).toBe("42501");
    for (let i = 0; i < 5; i += 1) await asUser(owner.id, (q) => q("select public.ad_account_connect_try($1)", [org]));
    expect((await tryIt(owner)).hint).toBe("ads:connect_rate");
    await asAdmin((q) => q("update app.ad_connect_tries set window_start = now() - interval '11 minutes' where user_id = $1", [owner.id]));
    await asUser(owner.id, (q) => q("select public.ad_account_connect_try($1)", [org]));
  });

  it("the cron jobs are scheduled off the hour", async () => {
    const jobs = await asAdmin(async (q) => {
      const has = (await q<{ n: string }>("select count(*) as n from pg_extension where extname = 'pg_cron'")).rows[0].n;
      if (has === "0") return null;
      return (await q<{ jobname: string; schedule: string }>("select jobname, schedule from cron.job where jobname like 'crm-ad-%' order by jobname")).rows;
    });
    if (jobs) {
      expect(jobs).toEqual([
        { jobname: "crm-ad-events-purge", schedule: "58 2 * * *" },
        { jobname: "crm-ad-spend-pull", schedule: "53 1,3-23 * * *" },
      ]);
    }
  });
});

// Review of 16 December 2026: the report meets the spend through one hash join on the campaign key, never a lookup per
// lead. Bulk fixture (triggers set aside, as server data) with real statistics: 20,000 leads in 30 days over 300
// campaigns, 300 campaigns x 90 days of pulled spend, 2,000 won deals.
describe("the ad performance report on a large business (ADS-04 review)", () => {
  let owner: U;
  let org: string;

  beforeAll(async () => {
    owner = await createUser("ads-bulk-owner");
    org = await createOrg(owner.id, "עסק גדול של מודעות");
    await asAdmin((q) => q(`update public.subscriptions set feature_overrides = '{"ad_platforms": true}' where organization_id = $1`, [org]));
    const status = await asAdmin(
      async (q) => (await q<{ id: string }>("select id from public.lead_statuses where organization_id = $1 and kind = 'open' order by position limit 1", [org])).rows[0].id,
    );
    const { pipelineId, stages } = await defaultPipeline(org);
    const won = stages.find((s) => s.kind === "won")!.id;
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q(
        `insert into public.deals (organization_id, name, pipeline_id, stage_id, status, amount_agorot, owner_id)
         select $1, 'עסקה ' || g, $2, $3, 'won', 10000 + g, $4 from generate_series(1, 2000) g`,
        [org, pipelineId, won, owner.id],
      );
      await q(
        `insert into public.leads (organization_id, status_id, full_name, campaign, utm, owner_id, created_at, last_contacted_at, converted_at, converted_deal_id)
         select $1, $2, 'ליד ' || g, case when g % 2 = 0 then 'קמפיין ' || (g % 300) else 'c' || (g % 300) end,
                jsonb_build_object('utm_content', 'מודעה ' || (g % 7)), $3, now() - make_interval(mins => g),
                case when g % 3 = 0 then now() end, d.converted_at, d.id
           from generate_series(1, 20000) g
           left join lateral (select x.id, now() as converted_at from public.deals x
                               where x.organization_id = $1 and g % 10 = 0 and x.name = 'עסקה ' || (g / 10)) d on true`,
        [org, status, owner.id],
      );
      await q(
        `insert into public.ad_spend_days (organization_id, platform, day, campaign_ref, campaign_name, cost_agorot)
         select $1, 'meta', current_date - d, 'c' || c, 'קמפיין ' || c, 1000 + c
           from generate_series(0, 299) c cross join generate_series(0, 89) d`,
        [org],
      );
    });
    await asAdmin((q) => q("analyze public.leads, public.deals, public.ad_spend_days, public.lead_statuses"));
  }, 300_000);

  it("90 days over 20,000 leads and 27,000 spend rows answers within the statement timeout", async () => {
    const run = async (days: number) => {
      const started = Date.now();
      const r = await asUser(owner.id, async (q) =>
        (await q<{ r: Answer }>(`select public.report_ad_performance($1, now() - interval '${days} days', now() + interval '1 day') as r`, [org])).rows[0].r,
      );
      return { r, took: Date.now() - started };
    };
    await run(90); // warm
    const { r, took } = await run(90);
    console.log(`report_ad_performance, 20,000 leads x 27,000 spend rows, 90 days: ${took} ms`);
    const totals = r.totals as Answer;
    expect(Number(totals.leads)).toBe(20000);
    expect(Number(totals.deals)).toBe(2000);
    expect(Number(totals.cost_entries)).toBe(27000);
    // a lead whose campaign holds the campaign's id meets the spend under the campaign's name
    const byCampaign = r.by_campaign as Answer[];
    expect(byCampaign.filter((c) => Number(c.cost) > 0)).toHaveLength(300);
    expect(Number(byCampaign.reduce((n, c) => n + Number(c.leads), 0))).toBe(20000);
    expect(took).toBeLessThan(3000);
    // the period is bounded
    expect(
      (await pgError(asUser(owner.id, (q) => q("select public.report_ad_performance($1, now() - interval '3661 days', now())", [org])))).hint,
    ).toBe("report:range");
  });
});
