import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createFakePaymentProvider,
  FAKE_PAGE_HOST,
  FAKE_SIGNATURE_HEADER,
  fakePaymentLinkId,
  fakeRecurringWebhookRequest,
  fakeTokenFor,
  signFakeWebhook,
} from "@/features/payment-links/providers/fake";
import { paymentProvider, paymentProviderCode } from "@/features/payment-links/providers/select";
import { isPaymentProviderCode } from "@/features/payment-links/providers/types";

const root = join(__dirname, "..", "..");

const LINK = "11111111-1111-4111-8111-111111111111";

describe("LNK-01: choosing the payment provider", () => {
  it("has none without PAYMENT_LINKS_PROVIDER, or with an unknown code (the feature is hidden)", () => {
    expect(paymentProvider({})).toBeNull();
    expect(paymentProvider({ PAYMENT_LINKS_PROVIDER: "tranzila" })).toBeNull();
    expect(paymentProvider({ PAYMENT_LINKS_PROVIDER: "toString" })).toBeNull();
  });

  it("gives the fake only off Vercel or on a Vercel development environment (owner (270) (1) א)", () => {
    expect(paymentProviderCode({ PAYMENT_LINKS_PROVIDER: "fake" })).toBe("fake");
    expect(paymentProviderCode({ PAYMENT_LINKS_PROVIDER: " FAKE ", VERCEL_ENV: "development" })).toBe("fake");
    expect(paymentProviderCode({ PAYMENT_LINKS_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(paymentProviderCode({ PAYMENT_LINKS_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
  });


  it("knows only the fake, and names a fake link fake_<link id>", () => {
    expect(isPaymentProviderCode("fake")).toBe(true);
    expect(isPaymentProviderCode("cardcom")).toBe(false);
    expect(fakePaymentLinkId(LINK)).toBe(`fake_${LINK}`);
  });
});

describe("LNK-01: the fake adapter", () => {
  it("makes no page, keeps the link pending until settled, and refunds at most what was paid", async () => {
    const fake = createFakePaymentProvider();
    const page = await fake.createPaymentPage({
      linkId: LINK,
      organizationId: LINK,
      amountAgorot: 50_000,
      currency: "ILS",
      maxInstallments: 3,
      expiresAt: new Date().toISOString(),
      title: "תשלום",
    });
    expect(page).toEqual({ providerLinkId: fakePaymentLinkId(LINK), hostedUrl: null });
    expect((await fake.getStatus(page.providerLinkId)).status).toBe("pending");
    fake.settle(page.providerLinkId, "paid", 3);
    const status = await fake.getStatus(page.providerLinkId);
    expect(status).toMatchObject({ status: "paid", paidAgorot: 50_000, installments: 3 });
    expect(await fake.refund({ idempotencyKey: "r1", providerPaymentId: status.providerPaymentId!, amountAgorot: 60_000 })).toEqual({ ok: false, code: "not_refundable" });
    const first = await fake.refund({ idempotencyKey: "r2", providerPaymentId: status.providerPaymentId!, amountAgorot: 10_000 });
    expect(first.ok).toBe(true);
    // LNK-07: the same key answers the same refund
    expect(await fake.refund({ idempotencyKey: "r2", providerPaymentId: status.providerPaymentId!, amountAgorot: 10_000 })).toEqual(first);
    // a settled link does not move again
    fake.settle(page.providerLinkId, "failed");
    expect((await fake.getStatus(page.providerLinkId)).status).toBe("paid");
  });

  it("SUB-06/07: makes a hosted card page on its declared host, and charges a token once per idempotency key", async () => {
    const fake = createFakePaymentProvider();
    const page = await fake.createTokenPage({ setupId: LINK, organizationId: LINK, title: "שמירת כרטיס" });
    expect(page.hostedUrl).toBe(`https://${FAKE_PAGE_HOST}/card/${LINK}`);
    expect(fake.pageHosts).toEqual([FAKE_PAGE_HOST]);
    const charge = { idempotencyKey: "c1", token: fakeTokenFor(LINK), amountAgorot: 10_000, currency: "ILS" as const, reference: "r" };
    const first = await fake.chargeToken(charge);
    expect(first.ok).toBe(true);
    // the same key answers the same charge: a retry never charges twice
    expect(await fake.chargeToken(charge)).toEqual(first);
    expect(await fake.chargeToken({ ...charge, idempotencyKey: "c2", token: "other" })).toEqual({ ok: false, code: "token_unknown", final: true });
    expect(await fake.chargeToken({ ...charge, idempotencyKey: "c3", amountAgorot: 10_051 })).toEqual({ ok: false, code: "card_declined", final: true });
    await expect(fake.chargeToken({ ...charge, idempotencyKey: "c4", amountAgorot: 10_052 })).rejects.toThrow();
  });

  it("SUB-06/07: accepts a recurring-charge webhook only with a valid signature, and reads a saved card's display fields only", async () => {
    const fake = createFakePaymentProvider({ webhookSecret: "s3cret" });
    const ORG = "33333333-3333-4333-8333-333333333333";
    const signed = fakeRecurringWebhookRequest({ eventId: "ev_9", type: "token.saved", reference: LINK, organizationId: ORG, last4: "1234", expMonth: 4, expYear: 2031 }, "s3cret");
    expect(await fake.verifyRecurringWebhook(signed)).toEqual({
      ok: true,
      event: {
        eventId: "ev_9",
        type: "token.saved",
        reference: LINK,
        organizationId: ORG,
        saved: { token: fakeTokenFor(LINK), last4: "1234", expMonth: 4, expYear: 2031 },
        providerPaymentId: null,
        amountAgorot: null,
        currency: null,
      },
    });
    // a saved card names the business the page was made for (review 6)
    expect(await fake.verifyRecurringWebhook(fakeRecurringWebhookRequest({ eventId: "ev_8", type: "token.saved", reference: LINK }, "s3cret"))).toEqual({ ok: false });
    // review 9: each webhook signs its own domain text, so a payment-link signature never passes as a recurring one
    expect(await fake.verifyRecurringWebhook({ headers: new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeWebhook(signed.body, "s3cret") }), body: signed.body })).toEqual({ ok: false });
    expect(await fake.verifyWebhook(signed)).toEqual({ ok: false });
    expect(await fake.verifyRecurringWebhook({ headers: signed.headers, body: signed.body.replace("1234", "9999") })).toEqual({ ok: false });
    const other = fakeRecurringWebhookRequest({ eventId: "ev_9", type: "token.saved", reference: LINK, organizationId: ORG }, "other");
    expect(await fake.verifyRecurringWebhook(other)).toEqual({ ok: false });
    const charge = fakeRecurringWebhookRequest({ eventId: "ev_10", type: "charge.succeeded", reference: LINK, paymentId: "p_1", amountAgorot: 500 }, "s3cret");
    expect(await fake.verifyRecurringWebhook(charge)).toMatchObject({ ok: true, event: { type: "charge.succeeded", saved: null, providerPaymentId: "p_1", amountAgorot: 500, currency: "ILS" } });
  });

  it("accepts a webhook only with a valid signature over the exact body", async () => {
    const fake = createFakePaymentProvider({ webhookSecret: "s3cret" });
    const body = JSON.stringify({ event_id: "ev_1", link_id: fakePaymentLinkId(LINK), status: "paid", paid_agorot: 100, currency: "ILS", payment_id: "p_1", installments: 2 });
    const signed = new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeWebhook(body, "s3cret") });
    expect(await fake.verifyWebhook({ headers: signed, body })).toEqual({
      ok: true,
      // LNK-04: the event's own id, so the database takes it once
      event: { eventId: "ev_1", providerLinkId: fakePaymentLinkId(LINK), status: "paid", paidAgorot: 100, currency: "ILS", providerPaymentId: "p_1", installments: 2 },
    });
    expect(await fake.verifyWebhook({ headers: signed, body: body.replace("100", "101") })).toEqual({ ok: false });
    expect(await fake.verifyWebhook({ headers: new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeWebhook(body, "other") }), body })).toEqual({ ok: false });
    expect(await fake.verifyWebhook({ headers: new Headers(), body })).toEqual({ ok: false });
    expect(await fake.verifyWebhook({ headers: new Headers({ [FAKE_SIGNATURE_HEADER]: "zz" }), body })).toEqual({ ok: false });
    const junk = "not json";
    expect(await fake.verifyWebhook({ headers: new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeWebhook(junk, "s3cret") }), body: junk })).toEqual({ ok: false });
  });
});

describe("LNK-03: card details never pass through our code", () => {
  // every file of the feature: no field for a card number, a security code or a typed expiry
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
  it("has no card-number or security-code field in src/features/payment-links or src/features/recurring-charge (SUB-07)", () => {
    const banned = /\b(card_?number|cardNumber|pan|cvv|cvc|cvv2|security_?code|securityCode)\b/i;
    for (const file of [...files(join(root, "src", "features", "payment-links")), ...files(join(root, "src", "features", "recurring-charge"))]) {
      const text = readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("//") && !line.trim().startsWith("*"))
        .join("\n");
      expect(banned.test(text), file).toBe(false);
    }
  });


  it("SUB-07: the automatic charge's screens hold no card input, and its tables no card number (only the last 4 and the expiry)", () => {
    const inputs = /<input|<Field|name="card|type="tel"/i;
    for (const file of files(join(root, "src", "features", "recurring-charge", "components"))) {
      expect(inputs.test(readFileSync(file, "utf8")), file).toBe(false);
    }
    const sql = readdirSync(join(root, "supabase", "migrations"))
      .filter((name) => /_recurring_(auto_charge|charge)/.test(name))
      .map((name) => readFileSync(join(root, "supabase", "migrations", name), "utf8"))
      .join("\n");
    expect(sql).toContain("card_last4");
    expect(/\b(card_?number|pan|cvv|cvc|security_?code)\s+(text|bigint|varchar)/i.test(sql)).toBe(false);
  });
});
