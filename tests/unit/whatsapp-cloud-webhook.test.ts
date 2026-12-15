import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createFakeCloudProvider } from "@/features/whatsapp/cloud/fake";
import { whatsappWebhook, type InboundMessage, type InboundStatus } from "@/features/whatsapp/cloud/payload";
import { whatsappCloudProvider } from "@/features/whatsapp/cloud/select";
import { verifyRoute, webhookRoute, type InboundAnswer, type RateAnswer, type WhatsAppDb } from "@/features/whatsapp/cloud/webhook";
import { whatsappEntryText } from "@/features/messaging/timeline-entry";
import { previousLeadLink, previousLeadText } from "@/features/activities/system-entries";
import { DEFAULT_TERMS } from "@/features/terminology/terms";

const SECRET = "app-secret-for-tests";
const sign = (body: string, secret = SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const payload = (value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: "1234567890" }, ...value } }] }],
});

function fakeDb(answer: InboundAnswer = { status: "ok", received: 1 }, rate: RateAnswer = { ok: true }) {
  const calls: { phoneNumberId: string; messages: InboundMessage[]; statuses: InboundStatus[] }[] = [];
  const rates: { phoneNumberId: string; items: number }[] = [];
  let made = 0;
  const db: WhatsAppDb = {
    async rateTake(phoneNumberId, items) {
      rates.push({ phoneNumberId, items });
      return rate;
    },
    async inbound(phoneNumberId, messages, statuses) {
      calls.push({ phoneNumberId, messages, statuses });
      return answer;
    },
  };
  return { calls, rates, made: () => made, factory: () => ((made += 1), db) };
}

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/whatsapp/webhook", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

describe("WA-03: the WhatsApp Cloud webhook payload", () => {
  it("reads messages and statuses by number: text, a reply's title, the profile name and the ad referral only", () => {
    const batches = whatsappWebhook(
      payload({
        contacts: [{ wa_id: "972501234567", profile: { name: "  דנה\u0007 " } }],
        messages: [
          {
            from: "972501234567",
            id: "wamid.A1",
            timestamp: "1700000000",
            type: "text",
            text: { body: "שלום" },
            referral: { source_id: "120200", source_type: "ad", source_url: "https://fb.me/x", headline: "מבצע", ctwa_clid: "ARAk-1", body: "ignored", image_url: "https://x" },
          },
          { from: "972501234567", id: "wamid.A2", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "x", title: "כן" } } },
          { from: "972501234567", id: "wamid.A3", type: "image", image: { id: "media", caption: "כיתוב", url: "https://never.kept" } },
          { from: "not-a-number", id: "wamid.bad", type: "text", text: { body: "x" } },
        ],
        statuses: [
          { id: "wamid.S1", status: "delivered", recipient_id: "9725" },
          { id: "wamid.S2", status: "failed", errors: [{ code: 131026, title: "x" }] },
          { id: "wamid.S3", status: "deleted" },
        ],
      }),
    );
    expect(batches).toEqual([
      {
        phoneNumberId: "1234567890",
        messages: [
          {
            id: "wamid.A1",
            from: "972501234567",
            type: "text",
            timestamp: "1700000000",
            body: "שלום",
            name: "דנה",
            referral: { source_id: "120200", source_type: "ad", source_url: "https://fb.me/x", headline: "מבצע", ctwa_clid: "ARAk-1" },
          },
          { id: "wamid.A2", from: "972501234567", type: "interactive", body: "כן", name: "דנה" },
          // WA-05: a media item's id and its caption; never Meta's address
          { id: "wamid.A3", from: "972501234567", type: "image", body: "כיתוב", name: "דנה", media: { id: "media" } },
        ],
        statuses: [
          { id: "wamid.S1", status: "delivered" },
          { id: "wamid.S2", status: "failed", code: "131026" },
        ],
      },
    ]);
  });

  it("refuses another object and too many items; ignores other fields", () => {
    expect(whatsappWebhook({ object: "page", entry: [] })).toBeNull();
    expect(whatsappWebhook(null)).toBeNull();
    const many = Array.from({ length: 501 }, (_, i) => ({ from: "972501234567", id: `wamid.${i}`, type: "text", text: { body: "x" } }));
    expect(whatsappWebhook(payload({ messages: many }))).toBeNull();
    expect(whatsappWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "account_update", value: {} }] }] })).toEqual([]);
  });
});

describe("WA-03: the webhook's order of checks", () => {
  const env = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: "verify-me" };
  const body = JSON.stringify(payload({ messages: [{ from: "972501234567", id: "wamid.1", type: "text", text: { body: "היי" } }] }));

  it("answers only the challenge, against the verify token", () => {
    const ok = verifyRoute(new Request("http://localhost/x?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc123"), { env });
    expect(ok.status).toBe(200);
    expect(verifyRoute(new Request("http://localhost/x?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=abc"), { env }).status).toBe(403);
    expect(verifyRoute(new Request("http://localhost/x?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc"), { env: {} }).status).toBe(503);
  });

  it("never reaches the database without a valid signature", async () => {
    const db = fakeDb();
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body, "other") }), { env, db: db.factory })).status).toBe(401);
    expect((await webhookRoute(post(body), { env, db: db.factory })).status).toBe(401);
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env: {}, db: db.factory })).status).toBe(503);
    expect(db.made()).toBe(0);
    const big = "x".repeat(256 * 1024 + 1);
    expect((await webhookRoute(post(big, { "x-hub-signature-256": sign(big) }), { env, db: db.factory })).status).toBe(413);
    expect(db.made()).toBe(0);
  });

  it("hands each number's batch to the database; a limit or a retry answers 429 so Meta sends it again", async () => {
    const db = fakeDb();
    const res = await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env, db: db.factory });
    expect(res.status).toBe(200);
    expect(db.calls).toEqual([{ phoneNumberId: "1234567890", messages: [{ id: "wamid.1", from: "972501234567", type: "text", body: "היי" }], statuses: [] }]);
    // review H1: the limits are taken first, in their own call, for the batch's items
    expect(db.rates).toEqual([{ phoneNumberId: "1234567890", items: 1 }]);
    const overRate = fakeDb(undefined, { rate_limited: true });
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env, db: overRate.factory })).status).toBe(429);
    expect(overRate.calls).toEqual([]);
    const limited = fakeDb({ rate_limited: true });
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env, db: limited.factory })).status).toBe(429);
    const retry = fakeDb({ status: "ok", retry: 1 });
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env, db: retry.factory })).status).toBe(429);
    const failing: WhatsAppDb = {
      async rateTake() {
        return { ok: true };
      },
      async inbound() {
        throw new Error("down");
      },
    };
    expect((await webhookRoute(post(body, { "x-hub-signature-256": sign(body) }), { env, db: () => failing })).status).toBe(500);
  });
});

describe("WA-02: the fake provider and its selection", () => {
  it("a token belongs to one number; the fake never runs on a deployed site", async () => {
    const fake = createFakeCloudProvider();
    expect(await fake.checkNumber("1234567", "fake-1234567-token")).toMatchObject({ ok: true });
    expect(await fake.checkNumber("1234567", "fake-7654321-token")).toEqual({ ok: false, code: "token_invalid" });
    expect(await fake.checkNumber("1234404", "fake-1234404-token")).toEqual({ ok: false, code: "not_found" });
    expect(whatsappCloudProvider({ WHATSAPP_PROVIDER: "fake" })?.code).toBe("fake");
    expect(whatsappCloudProvider({ WHATSAPP_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(whatsappCloudProvider({ WHATSAPP_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(whatsappCloudProvider({})).toBeNull();
  });
});

describe("WA-03: a WhatsApp message on the timeline", () => {
  it("shows its text, else its kind, and an outbound one's status", () => {
    const inbound = { channel: "whatsapp", direction: "inbound", status: "received" };
    expect(whatsappEntryText(inbound, { type: "text", body: "שלום" })).toBe("שלום");
    expect(whatsappEntryText(inbound, { type: "image", body: null })).toBe("(תמונה; התוכן לא נשמר במערכת)");
    expect(whatsappEntryText({ channel: "whatsapp", direction: "outbound", status: "read" }, { type: "text", body: "היי" })).toBe("היי\nנקראה.");
    expect(whatsappEntryText(inbound, undefined)).toBe("התקבלה.");
  });
});

describe("WA-03 (753) ב: the entry that points a new lead to the closed one", () => {
  it("is drawn in the business's words and links to the earlier lead by id only", () => {
    const id = "11111111-2222-4333-8444-555555555555";
    expect(previousLeadText(DEFAULT_TERMS)).toBe("פנייה חדשה ממספר של ליד קודם שנסגר.");
    expect(previousLeadLink("org-1", DEFAULT_TERMS, id)).toEqual({ href: `/o/org-1/leads/${id}`, label: "לליד הקודם" });
    expect(previousLeadLink("org-1", DEFAULT_TERMS, "not-an-id")).toBeNull();
    expect(previousLeadLink("org-1", DEFAULT_TERMS, null)).toBeNull();
  });
});
