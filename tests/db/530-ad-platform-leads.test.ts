import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = {
  arrival: string;
  lease: string;
  tiktok_lead_id: string;
  organization_id: string;
  integration_id: string;
  advertiser_id: string;
  ciphertext: string;
};

const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * CAP-13 (owner (818) א): leads from Google Ads lead forms and TikTok Lead Generation, under CAP-11's conditions:
 * service_role-only definer functions, no direct table access; the lead goes through intake_submit with the source
 * "Google Ads" / "TikTok"; a lead id is taken once per business; TikTok arrivals that failed are claimed again by the
 * sweep; nothing beyond what is needed is returned, and no business reaches another's connection, arrivals or leads.
 */
describe("Google Ads and TikTok leads (CAP-13)", () => {
  let owner: U, admin: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let google: { id: string; hook: string }, otherGoogle: { id: string; hook: string };
  let tiktok: string, otherTiktok: string;
  let seq = (process.pid % 100000) * 1000;
  const id = () => String(8000000000 + (seq += 1));
  let advertiser: string, otherAdvertiser: string;

  const one = async <T,>(fn: Parameters<typeof asService>[0]) => (await asService(fn)) as T;
  const key = (hook: string) => one<Answer | null>(async (q) => (await q<{ r: Answer | null }>("select public.google_lead_key($1) as r", [hook])).rows[0].r);
  const submit = (hook: string, integration: string, lead: Answer) =>
    one<string>(async (q) => (await q<{ r: string }>("select public.google_lead_submit($1, $2, $3) as r", [hook, integration, JSON.stringify(lead)])).rows[0].r);
  const receive = (adv: string, leads: unknown[]) =>
    one<Answer>(async (q) => (await q<{ r: Answer }>("select public.tiktok_lead_receive($1, $2) as r", [adv, JSON.stringify(leads)])).rows[0].r);
  const claim = (limit = 20, ids: string[] | null = null) =>
    one<Claimed[]>(async (q) => (await q<{ r: Claimed[] }>("select public.tiktok_lead_claim($1, $2::uuid[]) as r", [limit, ids])).rows[0].r);
  const finish = (c: Claimed, lead: Answer | null, error: string | null = null) =>
    one<string>(
      async (q) =>
        (await q<{ r: string }>("select public.tiktok_lead_finish($1, $2, $3, $4) as r", [c.arrival, c.lease, lead === null ? null : JSON.stringify(lead), error])).rows[0].r,
    );
  const arrivalOf = (arrival: string) => asAdmin(async (q) => (await q<Answer>("select * from app.ad_lead_arrivals where id = $1", [arrival])).rows[0]);
  const connectGoogle = (who: U, o: string) =>
    asUser(who.id, async (q) => {
      const made = (await q<{ id: string; external_id: string }>(
        "insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'google_ads_leads', 'chosen-by-me', 'גוגל') returning id, external_id",
        [o],
      )).rows[0];
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, made.id, envelope(`R29vZ2xl${o.slice(0, 4)}`)]);
      return { id: made.id, hook: made.external_id };
    });
  const connectTiktok = (who: U, o: string, adv: string) =>
    asUser(who.id, async (q) => {
      const made = (await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'tiktok_leads', $2, 'טיקטוק') returning id", [o, adv])).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, made, envelope(`VGlrVG9r${o.slice(0, 4)}`)]);
      return made;
    });
  const arrive = async (adv: string) => {
    const leadId = id();
    const got = await receive(adv, [{ id: leadId }]);
    const claimed = await claim(20, got.arrivals as string[]);
    return { leadId, got, claimed: claimed[0] };
  };

  beforeAll(async () => {
    owner = await createUser("adleads-owner");
    org = await createOrg(owner.id, "עסק הפרסום");
    admin = await addMember(org, owner.id, "admin", "adleads-admin");
    member = await addMember(org, owner.id, "member", "adleads-member");
    outsider = await createUser("adleads-outsider");
    otherOrg = await createOrg(outsider.id, "עסק שכן");
    advertiser = id();
    otherAdvertiser = id();
    google = await connectGoogle(owner, org);
    otherGoogle = await connectGoogle(outsider, otherOrg);
    tiktok = await connectTiktok(owner, org, advertiser);
    otherTiktok = await connectTiktok(outsider, otherOrg, otherAdvertiser);
  });

  it("a Google connection gets a server-made hook, up to 5 per business (834 ב), and a locked form of kind google_ads", async () => {
    expect(google.hook).toMatch(/^[0-9a-f]{32}$/);
    expect(google.hook).not.toBe(otherGoogle.hook);
    const extra: string[] = [];
    for (let i = 2; i <= 5; i += 1) {
      extra.push(
        await asUser(owner.id, async (q) =>
          (await q<{ id: string }>("insert into public.integrations (organization_id, provider, name) values ($1, 'google_ads_leads', $2) returning id", [org, `גוגל ${i}`])).rows[0].id,
        ),
      );
    }
    // each its own hook and its own form
    expect(await asAdmin((q) => count(q, "select 1 from public.forms where ad_lead_integration_id = any($1::uuid[])", [extra]))).toBe(4);
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, name) values ($1, 'google_ads_leads', 'שישי')", [org])))).toMatchObject({
      hint: "ad_leads:max",
    });
    // delta review L2: only live connections count; a disconnected one frees its place and counts again when it goes live
    await asAdmin((q) => q("update public.integrations set status = 'disconnected' where id = $1", [extra[0]]));
    extra.push(
      await asUser(owner.id, async (q) =>
        (await q<{ id: string }>("insert into public.integrations (organization_id, provider, name) values ($1, 'google_ads_leads', 'שישי') returning id", [org])).rows[0].id,
      ),
    );
    expect(await pgError(asAdmin((q) => q("update public.integrations set status = 'connected' where id = $1", [extra[0]])))).toMatchObject({ hint: "ad_leads:max" });
    await asUser(owner.id, (q) => q("delete from public.integrations where id = any($1::uuid[])", [extra]));
    const form = await asAdmin(async (q) =>
      (
        await q<Answer>(
          `select f.kind, f.name, f.assign_mode, f.owner_id, s.name as source, s.kind as source_kind from public.forms f
             join public.lead_sources s on s.organization_id = f.organization_id and s.id = f.source_id
            where f.ad_lead_integration_id = $1`,
          [google.id],
        )
      ).rows[0],
    );
    expect(form).toMatchObject({ kind: "google_ads", name: "Google Ads: גוגל", assign_mode: "round_robin", owner_id: null, source: "Google Ads", source_kind: "google_ads" });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.forms (organization_id, kind, name) values ($1, 'google_ads', 'x')", [org])))).toMatchObject({ hint: "form:ad_leads" });
    expect(await pgError(asUser(owner.id, (q) => q("update public.forms set name = 'x' where ad_lead_integration_id = $1", [google.id])))).toMatchObject({ hint: "form:ad_leads" });
    expect(await pgError(asUser(owner.id, (q) => q("delete from public.forms where ad_lead_integration_id = $1", [google.id])))).toMatchObject({ hint: "form:ad_leads" });
    // the hook never changes; the provider never changes
    expect(await pgError(asAdmin((q) => q("update public.integrations set external_id = 'abc' where id = $1", [google.id])))).toMatchObject({ hint: "integration:fixed" });
  });

  it("google_lead_key reads only the live connection's envelope; a wrong or disconnected hook answers nothing", async () => {
    const row = await key(google.hook);
    expect(Object.keys(row ?? {}).sort()).toEqual(["ciphertext", "integration_id", "organization_id"]);
    expect(row).toMatchObject({ organization_id: org, integration_id: google.id });
    expect(await key("0".repeat(32))).toBeNull();
    expect(await key("not-a-hook")).toBeNull();
    // reading writes nothing
    expect(await asAdmin((q) => count(q, "select 1 from app.ad_lead_arrivals where integration_id = $1", [google.id]))).toBe(0);
  });

  it("a Google lead becomes a lead through intake_submit: its source, its Google id, campaign ids, taken once", async () => {
    const leadId = `TeSter-${id()}-Abc_def.1`;
    expect(
      await submit(google.hook, google.id, {
        lead_id: leadId,
        full_name: "ליד מגוגל",
        phone: "050-7771234",
        email: "g@example.test",
        message: "שאלה: תשובה",
        campaign_id: "111",
        adgroup_id: "222",
        creative_id: "333",
        gclid: "Cj0KCQ_abc",
        owner_id: owner.id,
      }),
    ).toBe("accepted");
    const lead = await asAdmin(async (q) =>
      (
        await q<Answer>(
          `select l.full_name, l.email, l.google_lead_id, l.utm, l.gclid, s.name as source
             from public.leads l join public.lead_sources s on s.organization_id = l.organization_id and s.id = l.source_id
            where l.organization_id = $1 and l.google_lead_id = $2`,
          [org, leadId],
        )
      ).rows[0],
    );
    expect(lead).toMatchObject({
      full_name: "ליד מגוגל",
      email: "g@example.test",
      google_lead_id: leadId,
      source: "Google Ads",
      gclid: "Cj0KCQ_abc",
      utm: { utm_source: "google", utm_medium: "lead_form", utm_campaign: "111", utm_term: "222", utm_content: "333" },
    });
    expect(await submit(google.hook, google.id, { lead_id: leadId, full_name: "שוב", phone: "050-7772222" })).toBe("duplicate");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and google_lead_id = $2", [org, leadId]))).toBe(1);
    const stored = await asAdmin(async (q) => (await q<Answer>("select * from app.ad_lead_arrivals where provider_lead_id = $1", [leadId])).rows[0]);
    expect(stored).toMatchObject({ status: "done", outcome: "accepted", provider: "google_ads_leads" });
    expect(JSON.stringify(stored)).not.toContain("050-7771234");
    // the first real lead verifies the connection
    expect((await asAdmin((q) => q<Answer>("select verified_at from public.integrations where id = $1", [google.id]))).rows[0].verified_at).not.toBeNull();
    // a browser cannot set the Google id
    expect((await pgError(asUser(owner.id, (q) => q("update public.leads set google_lead_id = 'x' where organization_id = $1", [org])))).code).toBe("42501");
  });

  it("a Google test lead makes nothing; another business's hook or id never mixes; bad input is refused", async () => {
    const before = await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1", [otherOrg]));
    expect(await submit(otherGoogle.hook, otherGoogle.id, { is_test: true, lead_id: "TeSter-1", full_name: "x", phone: "050-1" })).toBe("test");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1", [otherOrg]))).toBe(before);
    // the hook of one business with the connection of another is unknown
    expect(await submit(google.hook, otherGoogle.id, { lead_id: "mix-1", full_name: "x", phone: "050-7773333" })).toBe("unknown");
    // the same Google lead id in two businesses is each one's own
    const shared = `shared-${id()}`;
    expect(await submit(google.hook, google.id, { lead_id: shared, full_name: "א", phone: "050-7774444" })).toBe("accepted");
    expect(await submit(otherGoogle.hook, otherGoogle.id, { lead_id: shared, full_name: "ב", phone: "050-7775555" })).toBe("accepted");
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where google_lead_id = $1", [shared]))).toBe(2);
    expect((await pgError(submit(google.hook, google.id, { lead_id: "bad id!", full_name: "x" }))).code).toBe("22023");
    expect((await pgError(submit("zz", google.id, { lead_id: "x" }))).code).toBe("22023");
  });

  it("Google: bad data is refused once; a closed business refuses; the plan key off refuses; the hourly limit holds", async () => {
    const bad = `bad-${id()}`;
    expect(await submit(google.hook, google.id, { lead_id: bad })).toBe("refused");
    expect(await submit(google.hook, google.id, { lead_id: bad, full_name: "מאוחר", phone: "050-7776666" })).toBe("refused");
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    try {
      expect(await submit(google.hook, google.id, { lead_id: `closed-${id()}`, full_name: "סגור", phone: "050-7777777" })).toBe("refused");
    } finally {
      await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    }
    const offNotices = () =>
      asAdmin(async (q) => Number((await q<{ n: string }>("select count(*) as n from public.notifications where organization_id = $1 and user_id = $2 and type = 'system' and title = 'פניות מפלטפורמות פרסום לא נקלטו: החבילה לא כוללת'", [org, owner.id])).rows[0].n));
    const offBefore = await offNotices();
    const off = `off-${id()}`;
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ meta_leads: false })]));
    try {
      expect(await submit(google.hook, google.id, { lead_id: off, full_name: "כבוי", phone: "050-7778888" })).toBe("refused");
      expect(await asAdmin(async (q) => (await q<Answer>("select last_error_code from app.ad_lead_arrivals where provider_lead_id = $1", [off])).rows[0])).toEqual({ last_error_code: "feature_off" });
      // RVW-235: the owners are told, once a business and day; a resend while the key is still off is refused again
      expect(await submit(google.hook, google.id, { lead_id: `off-${id()}`, full_name: "כבוי 2", phone: "050-7778889" })).toBe("refused");
      expect(await submit(google.hook, google.id, { lead_id: off, full_name: "כבוי", phone: "050-7778888" })).toBe("refused");
      expect(await offNotices()).toBe(offBefore === 0 ? 1 : offBefore);
      // no new connection and no reconnect without the key
      await asUser(owner.id, (q) => q("update public.integrations set status = 'disconnected' where id = $1", [google.id]));
      expect(await pgError(asUser(owner.id, (q) => q("update public.integrations set status = 'connected' where id = $1", [google.id])))).toMatchObject({ hint: "feature:meta_leads" });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
      await asUser(owner.id, (q) => q("update public.integrations set status = 'connected' where id = $1", [google.id]));
    }
    // RVW-235: once the key is back, the same lead delivered again is taken (as an expired one)
    expect(await submit(google.hook, google.id, { lead_id: off, full_name: "כבוי", phone: "050-7778888" })).toBe("accepted");
    await asAdmin((q) => q("update app.ad_lead_rate_counts set used = 1000, window_start = now() where bucket = $1", [`conn:${google.id}`]));
    try {
      expect(await submit(google.hook, google.id, { lead_id: `limit-${id()}`, full_name: "מוגבל", phone: "050-7779999" })).toBe("rate_limited");
    } finally {
      await asAdmin((q) => q("update app.ad_lead_rate_counts set used = 0 where bucket = $1", [`conn:${google.id}`]));
    }
  });

  it("Google: a transient intake failure keeps the arrival pending (no personal data) and Google's resend takes it", async () => {
    const leadId = `retry-${id()}`;
    const form = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.forms where ad_lead_integration_id = $1", [google.id])).rows[0].id);
    // intake_submit's per-form hour is full
    await asAdmin((q) =>
      q("insert into public.form_submissions (organization_id, form_id, status, payload) select $1, $2, 'spam', '{}'::jsonb from generate_series(1, 500)", [org, form]),
    );
    try {
      expect(await submit(google.hook, google.id, { lead_id: leadId, full_name: "חוזר", phone: "050-7770000" })).toBe("retry");
      expect(await asAdmin(async (q) => (await q<Answer>("select status, last_error_code from app.ad_lead_arrivals where provider_lead_id = $1", [leadId])).rows[0])).toEqual({
        status: "pending",
        last_error_code: "rate_limited",
      });
    } finally {
      await asAdmin((q) => q("update public.form_submissions set created_at = now() - interval '2 hours' where form_id = $1", [form]));
    }
    expect(await submit(google.hook, google.id, { lead_id: leadId, full_name: "חוזר", phone: "050-7770000" })).toBe("accepted");
  });

  it("review M2: a Google arrival pending 24 hours is given up with code expired; one notice a business day, counts only", async () => {
    const make = async () => {
      const leadId = `wait-${id()}`;
      await asAdmin((q) =>
        q(
          "insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id, received_at) values ($1, $2, 'google_ads_leads', $3, now() - interval '25 hours')",
          [org, google.id, leadId],
        ),
      );
      return leadId;
    };
    const fresh = `fresh-${id()}`;
    await asAdmin((q) =>
      q("insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id, received_at) values ($1, $2, 'google_ads_leads', $3, now() - interval '23 hours')", [
        org,
        google.id,
        fresh,
      ]),
    );
    const a = await make();
    const b = await make();
    const otherOld = `wait-${id()}`;
    await asAdmin((q) =>
      q(
        "insert into app.ad_lead_arrivals (organization_id, integration_id, provider, provider_lead_id, received_at) values ($1, $2, 'google_ads_leads', $3, now() - interval '25 hours')",
        [otherOrg, otherGoogle.id, otherOld],
      ),
    );
    const notices = (o: string) =>
      asAdmin(async (q) =>
        (await q<{ user_id: string; body: string }>("select user_id, body from public.notifications where organization_id = $1 and title = 'פניות מ-Google Ads לא נקלטו' order by user_id", [o])).rows,
      );
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.give_up_google_lead_arrivals() as n")).rows[0].n)).toBeGreaterThanOrEqual(3);
    for (const leadId of [a, b]) {
      expect(await asAdmin(async (q) => (await q<Answer>("select status, last_error_code from app.ad_lead_arrivals where provider_lead_id = $1", [leadId])).rows[0])).toEqual({
        status: "given_up",
        last_error_code: "expired",
      });
    }
    expect(await asAdmin(async (q) => (await q<Answer>("select status from app.ad_lead_arrivals where provider_lead_id = $1", [fresh])).rows[0])).toEqual({ status: "pending" });
    const told = await notices(org);
    expect(told.map((n) => n.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(told[0].body).toBe("2 פניות מ-Google Ads לא נקלטו; אפשר להוריד אותן מ-Google Ads (נשמרות שם 30 יום).");
    expect((await notices(otherOrg))[0].body).toBe("פנייה אחת מ-Google Ads לא נקלטה; אפשר להוריד אותה מ-Google Ads (נשמרות שם 30 יום).");
    // once a business day: another give-up the same day tells nobody again
    await make();
    await asAdmin((q) => q("select app.give_up_google_lead_arrivals()"));
    expect(await notices(org)).toHaveLength(2);
    // delta review L1: Google's later resend of an expired lead is taken like a pending one (the lead is in the body), once
    expect(await submit(google.hook, google.id, { lead_id: a, full_name: "מאוחר", phone: "050-7771212" })).toBe("accepted");
    expect(await asAdmin(async (q) => (await q<Answer>("select status, last_error_code from app.ad_lead_arrivals where provider_lead_id = $1", [a])).rows[0])).toEqual({
      status: "done",
      last_error_code: null,
    });
    expect(await asAdmin((q) => count(q, "select 1 from public.leads where google_lead_id = $1", [a]))).toBe(1);
    expect(await submit(google.hook, google.id, { lead_id: a, full_name: "מאוחר", phone: "050-7771212" })).toBe("duplicate");
  });

  it("delta review M1: wrong keys count per connection and sender; misses on hook A never refuse hook B from the same sender", async () => {
    const sender = "ab12".padEnd(64, "0");
    const other = "cd34".padEnd(64, "0");
    const ask = (integration: string | null, h: string | null, miss = false) =>
      one<boolean>(async (q) => (await q<{ r: boolean }>("select public.google_lead_sender($1, $2, $3) as r", [integration, h, miss])).rows[0].r);
    expect(await ask(google.id, sender)).toBe(true);
    for (let i = 0; i < 29; i += 1) await ask(google.id, sender, true);
    expect(await ask(google.id, sender)).toBe(true);
    expect(await ask(google.id, sender, true)).toBe(false);
    expect(await ask(google.id, sender)).toBe(false);
    // the same sender (Google's shared servers) posting to another business's hook is never refused for hook A's misses
    expect(await ask(otherGoogle.id, sender)).toBe(true);
    expect(await submit(otherGoogle.hook, otherGoogle.id, { lead_id: `b-${id()}`, full_name: "עסק אחר", phone: "050-7774545" })).toBe("accepted");
    // another sender on hook A is not refused either
    expect(await ask(google.id, other)).toBe(true);
    // no hash, a malformed one, or no such connection: never refused, never counted
    expect(await ask(google.id, null, true)).toBe(true);
    expect(await ask(google.id, "not-a-hash", true)).toBe(true);
    expect(await ask("00000000-0000-4000-8000-000000000000", sender, true)).toBe(true);
    expect(await asAdmin((q) => count(q, "select 1 from app.google_lead_sender_counts where integration_id = '00000000-0000-4000-8000-000000000000'"))).toBe(0);
    const cols = await asAdmin(async (q) =>
      (await q<{ c: string }>("select column_name as c from information_schema.columns where table_schema = 'app' and table_name = 'google_lead_sender_counts' order by 1")).rows.map((r) => r.c),
    );
    expect(cols).toEqual(["bucket", "integration_id", "misses", "organization_id", "window_start"]);
    // the window passes
    await asAdmin((q) => q("update app.google_lead_sender_counts set window_start = now() - interval '11 minutes' where integration_id = $1", [google.id]));
    expect(await ask(google.id, sender)).toBe(true);
    expect(await pgError(asUser(owner.id, (q) => q("select public.google_lead_sender($1, $2, false)", [google.id, sender])))).toMatchObject({ code: "42501" });
  });

  it("a TikTok connection: advertiser digits, an advertiser once per business, a form of kind tiktok, the source made once", async () => {
    expect(await pgError(asUser(admin.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'tiktok_leads', 'abc', 'x')", [otherOrg])))).toMatchObject({
      code: "42501",
    });
    expect(await pgError(asUser(owner.id, (q) => q("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'tiktok_leads', $2, 'x')", [org, advertiser])))).toMatchObject({
      hint: "ad_leads:same_account",
    });
    // a second ad account of the same business is its own connection (834 ב)
    const second = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'tiktok_leads', $2, 'שני') returning id", [org, id()])).rows[0].id,
    );
    await asUser(owner.id, (q) => q("delete from public.integrations where id = $1", [second]));
    const form = await asAdmin(async (q) =>
      (await q<Answer>("select f.kind, s.name as source from public.forms f join public.lead_sources s on s.id = f.source_id where f.ad_lead_integration_id = $1", [tiktok])).rows[0],
    );
    expect(form).toEqual({ kind: "tiktok", source: "TikTok" });
  });

  it("a fetched TikTok lead becomes a lead; a repeated id is taken once; claim answers only what the fetch needs", async () => {
    const { leadId, got, claimed } = await arrive(advertiser);
    expect(got).toEqual({ status: "ok", new: 1, arrivals: [claimed.arrival] });
    expect(Object.keys(claimed).sort()).toEqual(["advertiser_id", "arrival", "ciphertext", "integration_id", "lease", "organization_id", "tiktok_lead_id"]);
    expect(claimed).toMatchObject({ tiktok_lead_id: leadId, organization_id: org, integration_id: tiktok, advertiser_id: advertiser });
    expect(await finish(claimed, { full_name: "ליד מטיקטוק", phone: "050-8881234", campaign: "קמפיין קיץ", ad: "מודעה 1", status_id: "x" })).toBe("accepted");
    const lead = await asAdmin(async (q) =>
      (await q<Answer>("select l.full_name, l.tiktok_lead_id, l.utm, l.campaign from public.leads l where l.organization_id = $1 and l.tiktok_lead_id = $2", [org, leadId])).rows[0],
    );
    expect(lead).toMatchObject({ full_name: "ליד מטיקטוק", tiktok_lead_id: leadId, campaign: "קמפיין קיץ", utm: { utm_source: "tiktok", utm_medium: "lead_gen", utm_content: "מודעה 1" } });
    expect(await receive(advertiser, [{ id: leadId }, { id: leadId }])).toEqual({ status: "ok", new: 0, arrivals: [] });
    expect(await finish(claimed, { full_name: "שוב", phone: "050-8882222" })).toBe("stale");
    // the first fetch verified the connection
    expect((await asAdmin((q) => q<Answer>("select verified_at from public.integrations where id = $1", [tiktok]))).rows[0].verified_at).not.toBeNull();
  });

  it("TikTok: an unknown advertiser takes nothing; bad input refused; errors retried by the sweep; not found ends it", async () => {
    expect(await receive(id(), [{ id: id() }])).toEqual({ status: "unknown_advertiser" });
    expect((await pgError(receive("x", []))).code).toBe("22023");
    expect((await pgError(receive(advertiser, Array.from({ length: 101 }, () => ({ id: id() }))))).code).toBe("22023");
    const { claimed } = await arrive(advertiser);
    expect(await finish(claimed, null, "provider_unavailable")).toBe("retry");
    expect(await arrivalOf(claimed.arrival)).toMatchObject({ status: "pending", attempts: 1, last_error_code: "provider_unavailable", lease: null });
    expect((await claim(100, [claimed.arrival])).length).toBe(0);
    await asAdmin((q) => q("update app.ad_lead_arrivals set next_try_at = now() - interval '1 second' where id = $1", [claimed.arrival]));
    const swept = await claim(100, [claimed.arrival]);
    expect(swept.length).toBe(1);
    expect(await finish(swept[0], { full_name: "אחרי", phone: "050-8883333" })).toBe("accepted");
    const gone = await arrive(advertiser);
    expect(await finish(gone.claimed, null, "not_found")).toBe("refused");
    const odd = await arrive(advertiser);
    expect(await finish(odd.claimed, null, "Error: 050-1 failed")).toBe("retry");
    expect((await arrivalOf(odd.claimed.arrival)).last_error_code).toBe("error");
  });

  it("TikTok ownership: an advertiser verified by one business refuses another's connection going live", async () => {
    const shared = id();
    const third = await createUser("adleads-third");
    const thirdOrg = await createOrg(third.id, "עסק שלישי");
    const verified = await connectTiktok(third, thirdOrg, shared);
    const first = await arrive(shared);
    expect(await finish(first.claimed, { full_name: "מאמת", phone: "050-8884444" })).toBe("accepted");
    expect((await asAdmin((q) => q<Answer>("select verified_at from public.integrations where id = $1", [verified]))).rows[0].verified_at).not.toBeNull();
    // the same advertiser in another business: the token save is refused while it is verified elsewhere
    const fourth = await createUser("adleads-fourth");
    const fourthOrg = await createOrg(fourth.id, "עסק רביעי");
    const squat = await asUser(fourth.id, async (q) =>
      (await q<{ id: string }>("insert into public.integrations (organization_id, provider, external_id, name) values ($1, 'tiktok_leads', $2, 'x') returning id", [fourthOrg, shared])).rows[0].id,
    );
    expect(await pgError(asUser(fourth.id, (q) => q("select public.integration_secret_set($1, $2, $3, 1)", [fourthOrg, squat, envelope("U3F1YXQ")])))).toMatchObject({
      hint: "integration:advertiser_taken",
    });
    // the webhook gives the verified one only
    const got = await receive(shared, [{ id: id() }]);
    const rows = await asAdmin(async (q) => (await q<{ integration_id: string }>("select integration_id from app.ad_lead_arrivals where id = any($1::uuid[])", [got.arrivals])).rows);
    expect(rows.map((r) => r.integration_id)).toEqual([verified]);
  });

  it("TikTok: the plan key off refuses claimed and due arrivals; the hourly limit holds", async () => {
    const waitingLead = id();
    const waiting = await receive(advertiser, [{ id: waitingLead }]);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ meta_leads: false })]));
    try {
      expect(await claim(20, waiting.arrivals as string[])).toEqual([]);
      expect(await arrivalOf((waiting.arrivals as string[])[0])).toMatchObject({ status: "refused", last_error_code: "feature_off" });
      // RVW-235: delivered again while the key is still off: nothing new
      expect(await receive(advertiser, [{ id: waitingLead }])).toMatchObject({ new: 0 });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
    }
    // RVW-235: once the key is back, the same id delivered again is taken again (the same arrival, pending)
    expect(await receive(advertiser, [{ id: waitingLead }])).toMatchObject({ new: 1, arrivals: waiting.arrivals });
    expect(await arrivalOf((waiting.arrivals as string[])[0])).toMatchObject({ status: "pending", last_error_code: null });
    expect((await claim(20, waiting.arrivals as string[])).length).toBe(1);
    await asAdmin((q) => q("update app.ad_lead_rate_counts set used = 999, window_start = now() where bucket = $1", [`conn:${tiktok}`]));
    try {
      expect(await receive(advertiser, [{ id: id() }, { id: id() }])).toMatchObject({ status: "rate_limited", new: 1 });
    } finally {
      await asAdmin((q) => q("update app.ad_lead_rate_counts set used = 0 where bucket = $1", [`conn:${tiktok}`]));
    }
  });

  it("834 ב: each connection's leads go where owners and admins set them; the form follows only through the function", async () => {
    const viewer = await addMember(org, owner.id, "viewer", "adleads-viewer");
    const route = (who: U, integration: string, mode: string, ownerId: string | null, team: string | null = null) =>
      asUser(who.id, (q) => q("select public.ad_lead_routing_set($1, $2, $3, $4, $5)", [org, integration, mode, ownerId, team]));
    await route(owner, google.id, "owner", member.id);
    const formOf = () =>
      asAdmin(async (q) => (await q<Answer>("select assign_mode, owner_id, team_id from public.forms where ad_lead_integration_id = $1", [google.id])).rows[0]);
    expect(await formOf()).toEqual({ assign_mode: "owner", owner_id: member.id, team_id: null });
    const leadId = `routed-${id()}`;
    expect(await submit(google.hook, google.id, { lead_id: leadId, full_name: "מנותב", phone: "050-7771313" })).toBe("accepted");
    expect(await asAdmin(async (q) => (await q<Answer>("select owner_id from public.leads where google_lead_id = $1", [leadId])).rows[0])).toEqual({ owner_id: member.id });
    expect(await pgError(route(owner, google.id, "owner", null))).toMatchObject({ hint: "ad_lead_routing:owner" });
    expect(await pgError(route(owner, google.id, "owner", viewer.id))).toMatchObject({ hint: "ad_lead_routing:owner" });
    expect(await pgError(route(owner, google.id, "fixed", null))).toMatchObject({ hint: "ad_lead_routing:mode" });
    expect(await pgError(route(owner, google.id, "round_robin", null, "00000000-0000-4000-8000-000000000000"))).toMatchObject({ hint: "ad_lead_routing:team" });
    expect(await pgError(route(member, google.id, "round_robin", null))).toMatchObject({ code: "42501" });
    expect(await pgError(route(outsider, google.id, "round_robin", null))).toMatchObject({ code: "42501" });
    // another business's connection is not found from this business
    expect(await pgError(route(owner, otherGoogle.id, "round_robin", null))).toMatchObject({ code: "42501" });
    // delta review L3: a change needs the plan key
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ meta_leads: false })]));
    try {
      expect(await pgError(route(owner, google.id, "round_robin", null))).toMatchObject({ hint: "feature:meta_leads" });
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}' where organization_id = $1", [org]));
    }
    await route(admin, google.id, "round_robin", null);
    expect(await formOf()).toEqual({ assign_mode: "round_robin", owner_id: null, team_id: null });
    // a person still never writes the form directly
    expect(await pgError(asUser(owner.id, (q) => q("update public.forms set owner_id = $2 where ad_lead_integration_id = $1", [google.id, member.id])))).toMatchObject({ hint: "form:ad_leads" });
  });

  it("835 ב: a TikTok connection test with the stored token, INT-01's rules; 833 א: verified, logged, notices by platform", async () => {
    const advT = id();
    const connT = await connectTiktok(owner, org, advT);
    const connO = await connectTiktok(outsider, otherOrg, advT);
    type Claim = Record<string, unknown>;
    const testClaim = (o: string, conn: string, user: string) =>
      one<Claim>(async (q) => (await q<{ r: Claim }>("select public.tiktok_test_claim($1, $2, $3) as r", [o, conn, user])).rows[0].r);
    const testFinish = (o: string, conn: string, lease: unknown, result: string) =>
      one<string>(async (q) => (await q<{ r: string }>("select public.tiktok_test_finish($1, $2, $3, $4) as r", [o, conn, lease, result])).rows[0].r);
    try {
      for (const user of [member.id, outsider.id]) expect(await testClaim(org, connT, user)).toEqual({ refused: "not_found" });
      expect(await testClaim(org, connO, owner.id)).toEqual({ refused: "not_found" });
      const claimed = await testClaim(org, connT, owner.id);
      expect(Object.keys(claimed).sort()).toEqual(["advertiser_id", "ciphertext", "lease"]);
      expect(claimed.advertiser_id).toBe(advT);
      // a wrong lease does nothing
      expect(await testFinish(org, connT, "00000000-0000-4000-8000-000000000000", "ok")).toBe("expired");
      expect(await testFinish(org, connT, claimed.lease, "ok")).toBe("ok");
      const conn = await asAdmin(async (q) => (await q<Answer>("select verified_at is not null as verified, status from public.integrations where id = $1", [connT])).rows[0]);
      expect(conn).toEqual({ verified: true, status: "connected" });
      // the advertiser's other (unverified) connection of another business ended with page_taken, told by its platform's name
      expect(await asAdmin(async (q) => (await q<Answer>("select status, last_error_code from public.integrations where id = $1", [connO])).rows[0])).toEqual({
        status: "error",
        last_error_code: "page_taken",
      });
      expect(
        await asAdmin(async (q) =>
          (await q<{ title: string; body: string }>("select title, body from public.notifications where organization_id = $1 and entity_id = $2 and type = 'system'", [otherOrg, connO])).rows[0],
        ),
      ).toEqual({ title: "חיבור ל-TikTok הפסיק לעבוד", body: "חשבון הפרסום מחובר לעסק אחר במקסוז, ולכן פניות ממנו לא ייכנסו כאן." });
      expect(await testClaim(otherOrg, connO, outsider.id)).toEqual({ refused: "closed" });
      // the INT-03 log: verified (the existing trigger) and the test's own line
      const kinds = await asAdmin(async (q) =>
        (await q<{ kind: string }>("select kind from public.integration_events where connection_id = $1 order by created_at, kind", [connT])).rows.map((r) => r.kind),
      );
      expect(kinds).toEqual(expect.arrayContaining(["verified", "test_ok"]));
      // a failed test keeps its code
      const second = await testClaim(org, connT, owner.id);
      expect(await testFinish(org, connT, second.lease, "token_invalid")).toBe("token_invalid");
      expect(await asAdmin(async (q) => (await q<Answer>("select last_error_code from public.integrations where id = $1", [connT])).rows[0])).toEqual({ last_error_code: "token_invalid" });
      // 5 tests per connection in 10 minutes
      for (let i = 0; i < 3; i += 1) expect(await testClaim(org, connT, owner.id)).toHaveProperty("lease");
      const refused = await testClaim(org, connT, owner.id);
      expect(refused.refused).toBe("rate");
      expect(refused.retry_seconds).toBeGreaterThan(0);
      for (const run of [asAnon, (fn: Parameters<typeof asAnon>[0]) => asUser(owner.id, fn)]) {
        expect(await pgError(run((q) => q("select public.tiktok_test_claim($1, $2, $3)", [org, connT, owner.id])))).toMatchObject({ code: "42501" });
        expect(await pgError(run((q) => q("select public.tiktok_test_finish($1, $2, gen_random_uuid(), 'ok')", [org, connT])))).toMatchObject({ code: "42501" });
      }
    } finally {
      await asAdmin((q) => q("delete from public.integrations where id = any($1::uuid[])", [[connT, connO]]));
    }
  });

  it("only the service role calls the webhook functions; the summary is for owners and admins of the business", async () => {
    for (const run of [asAnon, (fn: Parameters<typeof asAnon>[0]) => asUser(owner.id, fn)]) {
      expect(await pgError(run((q) => q("select public.google_lead_key('x')")))).toMatchObject({ code: "42501" });
      expect(await pgError(run((q) => q("select public.google_lead_submit('x', gen_random_uuid(), '{}')")))).toMatchObject({ code: "42501" });
      expect(await pgError(run((q) => q("select public.tiktok_lead_receive('1', '[]')")))).toMatchObject({ code: "42501" });
      expect(await pgError(run((q) => q("select public.tiktok_lead_claim(1, null)")))).toMatchObject({ code: "42501" });
      expect(await pgError(run((q) => q("select public.tiktok_lead_finish(gen_random_uuid(), gen_random_uuid(), null, 'x')")))).toMatchObject({ code: "42501" });
      expect(await pgError(run((q) => q("select * from app.ad_lead_arrivals")))).toMatchObject({ code: "42501" });
    }
    const summary = await asUser(admin.id, async (q) => (await q<{ r: Record<string, Answer> }>("select public.ad_lead_summary($1) as r", [org])).rows[0].r);
    expect(Object.keys(summary).sort()).toEqual([google.id, tiktok].sort());
    expect(Object.keys(summary[google.id]).sort()).toEqual(["done", "given_up", "last_received_at", "pending", "refused", "verified"]);
    for (const who of [member, outsider]) {
      expect(await pgError(asUser(who.id, (q) => q("select public.ad_lead_summary($1)", [org])))).toMatchObject({ code: "42501" });
    }
    // another business's connection is invisible to this one's owner
    expect(await asUser(owner.id, (q) => count(q, "select 1 from public.integrations where id = any($1::uuid[])", [[otherGoogle.id, otherTiktok]]))).toBe(0);
  });
});
