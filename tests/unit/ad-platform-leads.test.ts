import { createHmac, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { googleLeadsEnabled } from "@/features/google-ads-leads/enabled";
import { googleKeyMatches, newGoogleKey } from "@/features/google-ads-leads/key";
import { googleWebhook } from "@/features/google-ads-leads/payload";
import { googleLeadsRoute, type GoogleLeadsDb, type GoogleLeadsDeps } from "@/features/google-ads-leads/webhook";
import { encryptSecret, parseSecretKey } from "@/features/integrations/crypto";
import { fetchClaimed, tiktokSweepCore, tiktokWebhookRoute, type TiktokLeadsDb, type TiktokLeadsDeps } from "@/features/tiktok-leads/core";
import { finishLeadFrom } from "@/features/tiktok-leads/fields";
import { createFakeTiktokProvider } from "@/features/tiktok-leads/provider/fake";
import { tiktokLeadsProvider } from "@/features/tiktok-leads/provider/select";
import { tiktokSignatureValid } from "@/features/tiktok-leads/signature";
import { tiktokSweep } from "@/features/tiktok-leads/sweep";
import { tiktokTestMessage, type TiktokTestOutcome } from "@/features/tiktok-leads/test-messages";
import { googleLeadsApiNotConfigured } from "@/features/google-ads-leads/api";
import { MAX_LEADS, tiktokLeadWebhook } from "@/features/tiktok-leads/webhook-payload";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONN = "22222222-2222-4222-8222-222222222222";
const HOOK = "0123456789abcdef0123456789abcdef";
const KEY = parseSecretKey(randomBytes(32).toString("base64"), "1");
if (!KEY) throw new Error("no key");

// ---------------------------------------------------------------- Google Ads

const googleKey = newGoogleKey();
const envelope = encryptSecret(googleKey, KEY, { organizationId: ORG, integrationId: CONN, externalId: HOOK });

function googleDb(overrides: Partial<GoogleLeadsDb> = {}) {
  const calls: string[] = [];
  const db: GoogleLeadsDb = {
    async sender(_integration, _ip, miss) {
      calls.push(miss ? "miss" : "sender");
      return true;
    },
    async key() {
      calls.push("key");
      return { organization_id: ORG, integration_id: CONN, ciphertext: envelope };
    },
    async submit() {
      calls.push("submit");
      return "accepted";
    },
    ...overrides,
  };
  return { db, calls };
}
const SENDER = "a".repeat(64);
const googleDeps = (db: GoogleLeadsDb | null, logs: string[] = []): GoogleLeadsDeps => ({
  enabled: true,
  sender: SENDER,
  db: () => db,
  keys: [KEY],
  log: (e) => void logs.push(e),
});
const googleBody = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    lead_id: "TeSter-123-ABC",
    api_version: "1.0",
    form_id: 40000000000,
    campaign_id: 12345,
    adgroup_id: "678",
    creative_id: 999,
    gcl_id: "Cj0KCQiA_abc",
    google_key: googleKey,
    is_test: false,
    user_column_data: [
      { column_name: "Full Name", string_value: "  ישראל ישראלי ", column_id: "FULL_NAME" },
      { column_name: "User Email", string_value: "Israel@Example.TEST", column_id: "EMAIL" },
      { column_name: "User Phone", string_value: "+972501234567", column_id: "PHONE_NUMBER" },
      { column_name: "מה מעניין?", string_value: "שיפוץ מטבח", column_id: "ANY" },
    ],
    ...extra,
  });
const googlePost = (body: string, headers: Record<string, string> = {}) =>
  new Request(`https://app.example/api/google-ads/leads/${HOOK}`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

describe("CAP-13 Google Ads: the payload", () => {
  it("reads the lead's own fields, the campaign ids and the key apart; every other answer goes to the message", () => {
    const parsed = googleWebhook(JSON.parse(googleBody()));
    expect(parsed?.googleKey).toBe(googleKey);
    expect(parsed?.lead).toEqual({
      lead_id: "TeSter-123-ABC",
      is_test: false,
      full_name: "ישראל ישראלי",
      phone: "+972501234567",
      email: "israel@example.test",
      company_name: null,
      message: "מה מעניין?: שיפוץ מטבח",
      campaign_id: "12345",
      adgroup_id: "678",
      creative_id: "999",
      gclid: "Cj0KCQiA_abc",
    });
    // the key never travels inside the lead
    expect(JSON.stringify(parsed?.lead)).not.toContain(googleKey);
  });

  it("joins first and last names, drops a malformed id and refuses what is not an object", () => {
    const parsed = googleWebhook({
      lead_id: "bad id!",
      user_column_data: [
        { column_id: "FIRST_NAME", string_value: "דנה" },
        { column_id: "LAST_NAME", string_value: "כהן" },
      ],
    });
    expect(parsed?.lead).toMatchObject({ lead_id: null, full_name: "דנה כהן" });
    expect(googleWebhook([])).toBeNull();
    expect(googleWebhook("x")).toBeNull();
  });

  it("compares keys timing-safe by hash: equal only for the same value, never for an empty side", () => {
    expect(googleKeyMatches(googleKey, googleKey)).toBe(true);
    expect(googleKeyMatches(`${googleKey}x`, googleKey)).toBe(false);
    expect(googleKeyMatches("", "")).toBe(false);
    expect(googleKeyMatches(null, googleKey)).toBe(false);
    expect(newGoogleKey()).not.toBe(newGoogleKey());
    expect(newGoogleKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("CAP-13 Google Ads: the route checks the key before anything is written", () => {
  it("a right key reads the envelope, then submits", async () => {
    const { db, calls } = googleDb();
    const response = await googleLeadsRoute(googlePost(googleBody()), HOOK, googleDeps(db));
    expect(response.status).toBe(200);
    expect(calls).toEqual(["key", "sender", "submit"]);
  });

  it("a wrong key answers 401 and never submits; one counter line, no body", async () => {
    const { db, calls } = googleDb();
    const logs: string[] = [];
    const response = await googleLeadsRoute(googlePost(googleBody({ google_key: "wrong" })), HOOK, googleDeps(db, logs));
    expect(response.status).toBe(401);
    expect(calls).toEqual(["key", "sender", "miss"]);
    expect(logs).toEqual(["google_leads.key_refused"]);
  });

  it("a missing key, a bad hook or a large body never reach the database", async () => {
    let made = 0;
    const deps: GoogleLeadsDeps = { enabled: true, sender: SENDER, db: () => (made++, googleDb().db), keys: [KEY], log: () => undefined };
    expect((await googleLeadsRoute(googlePost(googleBody({ google_key: undefined })), HOOK, deps)).status).toBe(401);
    expect((await googleLeadsRoute(googlePost(googleBody()), "NOT-A-HOOK", deps)).status).toBe(404);
    expect((await googleLeadsRoute(googlePost("x".repeat(70 * 1024)), HOOK, deps)).status).toBe(413);
    expect((await googleLeadsRoute(googlePost("{not json"), HOOK, deps)).status).toBe(400);
    expect(made).toBe(0);
  });

  it("an envelope of another connection does not decrypt (503, nothing submitted); an unknown hook is 404", async () => {
    const other = encryptSecret(googleKey, KEY, { organizationId: ORG, integrationId: CONN, externalId: "f".repeat(32) });
    const moved = googleDb({ key: async () => ({ organization_id: ORG, integration_id: CONN, ciphertext: other }) });
    expect((await googleLeadsRoute(googlePost(googleBody()), HOOK, googleDeps(moved.db))).status).toBe(503);
    expect(moved.calls).not.toContain("submit");
    const none = googleDb({ key: async () => null });
    expect((await googleLeadsRoute(googlePost(googleBody()), HOOK, googleDeps(none.db))).status).toBe(404);
    // an unknown hook is never counted (delta review M1)
    expect(none.calls).toEqual([]);
  });

  it("review M1: until GOOGLE_ADS_LEADS_ENABLED=on, 503 and nothing is read", async () => {
    let made = 0;
    const deps: GoogleLeadsDeps = { ...googleDeps(null), enabled: false, db: () => (made++, googleDb().db) };
    expect((await googleLeadsRoute(googlePost(googleBody()), HOOK, deps)).status).toBe(503);
    expect(made).toBe(0);
    expect(googleLeadsEnabled({ GOOGLE_ADS_LEADS_ENABLED: "on" })).toBe(true);
    expect(googleLeadsEnabled({ GOOGLE_ADS_LEADS_ENABLED: "true" })).toBe(false);
    expect(googleLeadsEnabled({})).toBe(false);
  });

  it("delta review M1: a sender over this connection's wrong keys gets 429 before the decrypt; the count names the connection", async () => {
    const seen: string[] = [];
    const { db, calls } = googleDb({
      sender: async (integration) => {
        seen.push(integration);
        return false;
      },
    });
    const response = await googleLeadsRoute(googlePost(googleBody()), HOOK, googleDeps(db));
    expect(response.status).toBe(429);
    expect(calls).toEqual(["key"]);
    expect(seen).toEqual([CONN]);
  });

  it("maps the database's outcomes: retry 503 (Google sends again), rate limited 429, taken once 200", async () => {
    for (const [outcome, status] of [
      ["retry", 503],
      ["rate_limited", 429],
      ["duplicate", 200],
      ["refused", 200],
      ["test", 200],
      ["unknown", 404],
    ] as const) {
      const { db } = googleDb({ submit: async () => outcome });
      expect((await googleLeadsRoute(googlePost(googleBody()), HOOK, googleDeps(db))).status, outcome).toBe(status);
    }
    expect((await googleLeadsRoute(googlePost(googleBody()), HOOK, { ...googleDeps(googleDb().db), keys: [] })).status).toBe(503);
  });
});

// ---------------------------------------------------------------- TikTok

const SECRET = "tiktok-app-secret-for-tests";
const NOW = Math.floor(Date.now() / 1000);
const sign = (body: string, t = NOW, secret = SECRET) => `t=${t},s=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
const ttBody = (leads: string[], advertiser = "7001") => JSON.stringify({ advertiser_id: advertiser, leads: leads.map((lead_id) => ({ lead_id })) });
const ttPost = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://app.example/api/tiktok/leads", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

function ttDb(overrides: Partial<TiktokLeadsDb> = {}) {
  const calls: { fn: string; args: unknown[] }[] = [];
  const db: TiktokLeadsDb = {
    async receive(...args) {
      calls.push({ fn: "receive", args });
      return { status: "ok", new: 1, arrivals: ["a1"] };
    },
    async claim(...args) {
      calls.push({ fn: "claim", args });
      return [];
    },
    async finish(...args) {
      calls.push({ fn: "finish", args });
      return "accepted";
    },
    ...overrides,
  };
  return { db, calls };
}
const deferred: Promise<void>[] = [];
const ttDeps = (db: TiktokLeadsDb | null): TiktokLeadsDeps => ({ db: () => db, provider: createFakeTiktokProvider(), keys: [KEY], defer: (work) => void deferred.push(work()) });

describe("CAP-13 TikTok: the signature and the payload", () => {
  it("accepts only the HMAC of the timestamp and the raw body, within five minutes", () => {
    const body = ttBody(["5"]);
    const raw = new TextEncoder().encode(body);
    expect(tiktokSignatureValid(raw, sign(body), SECRET, NOW)).toBe(true);
    expect(tiktokSignatureValid(raw, sign(body, NOW, "other"), SECRET, NOW)).toBe(false);
    expect(tiktokSignatureValid(raw, sign(body, NOW - 301), SECRET, NOW)).toBe(false);
    expect(tiktokSignatureValid(raw, sign(`${body} `), SECRET, NOW)).toBe(false);
    expect(tiktokSignatureValid(raw, null, SECRET, NOW)).toBe(false);
    expect(tiktokSignatureValid(raw, sign(body), "", NOW)).toBe(false);
  });

  it("keeps only advertiser and lead ids, once each, at most MAX_LEADS", () => {
    expect(tiktokLeadWebhook({ events: [{ advertiser_id: 7001, lead_id: "1" }, { advertiser_id: "7001", leads: [{ lead_id: "1" }, { lead_id: 2 }, { lead_id: "x" }] }] })).toEqual([
      { advertiserId: "7001", leads: [{ id: "1" }, { id: "2" }] },
    ]);
    expect(tiktokLeadWebhook({ advertiser_id: "x", lead_id: "1" })).toEqual([]);
    expect(tiktokLeadWebhook({ advertiser_id: "1", leads: Array.from({ length: MAX_LEADS + 1 }, (_, i) => ({ lead_id: String(i + 1) })) })).toBeNull();
    expect(tiktokLeadWebhook(null)).toBeNull();
  });

  it("maps a lead's answers into the intake's fields and the message", () => {
    expect(
      finishLeadFrom({
        fields: [
          { name: "first_name", value: "נועה" },
          { name: "last_name", value: "לוי" },
          { name: "Email", value: "NOA@EXAMPLE.TEST" },
          { name: "phone_number", value: "+972521234567" },
          { name: "שאלה", value: "תשובה" },
        ],
        campaign_name: "קיץ",
        ad_name: "מודעה",
      }),
    ).toEqual({ full_name: "נועה לוי", email: "noa@example.test", phone: "+972521234567", company_name: null, message: "שאלה: תשובה", campaign: "קיץ", ad: "מודעה" });
  });

  it("the fake provider is local only and binds a token to its advertiser", async () => {
    expect(tiktokLeadsProvider({ TIKTOK_LEADS_PROVIDER: "fake" })?.code).toBe("fake");
    expect(tiktokLeadsProvider({ TIKTOK_LEADS_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(tiktokLeadsProvider({ TIKTOK_LEADS_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(tiktokLeadsProvider({})).toBeNull();
    const fake = createFakeTiktokProvider();
    expect(await fake.checkAdvertiser("7001", "fake-7001-x")).toEqual({ ok: true });
    expect(await fake.checkAdvertiser("7001", "fake-7002-x")).toEqual({ ok: false, code: "token_invalid" });
  });
});

describe("CAP-13 TikTok: the route checks the signature before the database", () => {
  it("a bad or missing signature answers 401 and never makes a client", async () => {
    let made = 0;
    const deps: TiktokLeadsDeps = { ...ttDeps(null), db: () => (made++, ttDb().db) };
    const body = ttBody(["5"]);
    expect((await tiktokWebhookRoute(ttPost(body, { "tiktok-signature": sign(body, NOW, "other") }), SECRET, deps)).status).toBe(401);
    expect((await tiktokWebhookRoute(ttPost(body), SECRET, deps)).status).toBe(401);
    expect((await tiktokWebhookRoute(ttPost(body, { "tiktok-signature": sign(body) }), undefined, deps)).status).toBe(503);
    expect((await tiktokWebhookRoute(ttPost("x".repeat(300 * 1024)), SECRET, deps)).status).toBe(413);
    expect(made).toBe(0);
  });

  it("a signed webhook records the ids, then fetches the new ones with the decrypted token", async () => {
    const token = "fake-7001-token";
    const cipher = encryptSecret(token, KEY, { organizationId: ORG, integrationId: CONN, externalId: "7001" });
    const { db, calls } = ttDb({
      async claim(...args) {
        calls.push({ fn: "claim", args });
        return [{ arrival: "a1", lease: "l1", tiktok_lead_id: "55", organization_id: ORG, integration_id: CONN, advertiser_id: "7001", ciphertext: cipher }];
      },
    });
    const body = ttBody(["55"]);
    const response = await tiktokWebhookRoute(ttPost(body, { "tiktok-signature": sign(body) }), SECRET, ttDeps(db));
    expect(response.status).toBe(200);
    await Promise.all(deferred);
    expect(calls.map((c) => c.fn)).toEqual(["receive", "claim", "finish"]);
    expect(calls[0].args).toEqual(["7001", [{ id: "55" }]]);
    const finished = calls[2].args[2] as Record<string, unknown>;
    expect(finished.full_name).toMatch(/^ליד מטיקטוק/);
    // the token never reaches the database
    expect(JSON.stringify(calls)).not.toContain(token);
  });

  it("a rate-limited receive answers 429; an envelope that does not decrypt ends as secret_unreadable", async () => {
    const limited = ttDb({ receive: async () => ({ status: "rate_limited", new: 0, arrivals: [] }) });
    const body = ttBody(["5"]);
    expect((await tiktokWebhookRoute(ttPost(body, { "tiktok-signature": sign(body) }), SECRET, ttDeps(limited.db))).status).toBe(429);
    const { db, calls } = ttDb();
    await fetchClaimed(
      [{ arrival: "a1", lease: "l1", tiktok_lead_id: "5", organization_id: ORG, integration_id: CONN, advertiser_id: "7001", ciphertext: "ps1.1.AAAAAAAAAAAAAAAA.xx.BBBBBBBBBBBBBBBBBBBBBB" }],
      db,
      createFakeTiktokProvider(),
      [KEY],
    );
    expect(calls).toEqual([{ fn: "finish", args: ["a1", "l1", null, "secret_unreadable"] }]);
  });

  it("the sweep needs the shared secret, a provider and the key", async () => {
    const { db } = ttDb();
    const req = (auth?: string) => new Request("https://app.example/api/tiktok/leads/sweep", { method: "POST", headers: auth ? { authorization: auth } : {} });
    expect((await tiktokSweep(req("Bearer s3cret"), ttDeps(db), {})).status).toBe(503);
    expect((await tiktokSweep(req("Bearer wrong"), ttDeps(db), { PUSH_DISPATCH_SECRET: "s3cret" })).status).toBe(401);
    expect((await tiktokSweep(req("Bearer s3cret"), ttDeps(db), { PUSH_DISPATCH_SECRET: "s3cret" })).status).toBe(200);
    expect((await tiktokSweepCore({ ...ttDeps(db), provider: null })).status).toBe(503);
  });
});

describe("CAP-13 owner answers (832)-(835)", () => {
  it("835 ב: every TikTok test outcome has a Hebrew line; only ok is a success", () => {
    const outcomes: TiktokTestOutcome[] = [
      "ok", "page_taken", "token_invalid", "not_found", "provider_unavailable", "rate_limited", "secret_unreadable", "changed", "closed", "expired",
      "busy", "error", "no_provider", "no_key", "refused_not_found", "refused_read_only", "refused_feature", "refused_closed", "refused_no_secret", "refused_rate",
    ];
    for (const outcome of outcomes) {
      const message = tiktokTestMessage(outcome, 120);
      expect(message.ok, outcome).toBe(outcome === "ok");
      expect(message.text, outcome).toMatch(/[\u0590-\u05FF]/);
    }
    expect(tiktokTestMessage("refused_rate", 120).text).toContain("בעוד 2 דקות");
    expect(tiktokTestMessage("ok").text).toContain("החיבור עובד");
  });

  it("832 ג: the Google Ads API sweep has a contract and, until keys exist, answers not configured", async () => {
    expect(await googleLeadsApiNotConfigured.listLeads("123", new Date(), 10)).toEqual({ ok: false, code: "not_configured" });
  });
});
