import { createHmac, timingSafeEqual } from "node:crypto";

import type {
  BillingProvider,
  BillingWebhookEvent,
  BillingWebhookVerdict,
  PlatformInvoice,
  PlatformInvoiceProvider,
  SavedMethod,
} from "./types";

/**
 * BIL-03/04/07: the fake clearing provider and the fake platform invoice provider. They charge nothing, open no page and call
 * no network; they keep what they were asked in memory of this server process (the last 100 invoices and emails), so tests
 * and a developer can drive the flow. Chosen only by BILLING_PROVIDER=fake and never on a Vercel production or preview
 * deployment (select.ts); the database accepts them only while app.settings `billing_fake` is 'on'.
 */

/** The fake's page host (a reserved name that never resolves), as app.billing_page_hosts('fake') lists it. */
export const BILLING_FAKE_PAGE_HOSTS: readonly string[] = ["pay.fake-billing.invalid"];

export const BILLING_FAKE_SIGNATURE_HEADER = "x-fake-billing-signature";
export const BILLING_FAKE_TEST_SECRET = "fake-billing-secret";

export function signFakeBillingWebhook(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function signatureMatches(given: string | null, body: string, secret: string): boolean {
  if (!given || !/^[0-9a-f]{64}$/.test(given)) return false;
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(signFakeBillingWebhook(body, secret), "hex"));
}

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TYPES = ["token.saved", "charge.succeeded", "charge.failed"] as const;

function readEvent(body: string): BillingWebhookEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.event_id !== "string" || !ID.test(v.event_id)) return null;
  if (typeof v.type !== "string" || !(TYPES as readonly string[]).includes(v.type)) return null;
  if (typeof v.request_id !== "string" || !UUID.test(v.request_id)) return null;
  const whole = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null);
  let saved: SavedMethod | null = null;
  if (v.type === "token.saved") {
    const t = v.token;
    if (typeof t !== "string" || !ID.test(t) || typeof v.last4 !== "string" || !/^[0-9]{4}$/.test(v.last4)) return null;
    const month = whole(v.exp_month);
    const year = whole(v.exp_year);
    if (month === null || year === null || month < 1 || month > 12 || year < 2000 || year > 2100) return null;
    saved = { token: t, last4: v.last4, expMonth: month, expYear: year };
  }
  return {
    eventId: v.event_id,
    type: v.type as BillingWebhookEvent["type"],
    requestId: v.request_id,
    providerPaymentId: typeof v.payment_id === "string" && ID.test(v.payment_id) ? v.payment_id : null,
    amountAgorot: whole(v.amount_agorot),
    currency: typeof v.currency === "string" && /^[A-Z]{3}$/.test(v.currency) ? v.currency : null,
    saved,
  };
}

/** TEST ONLY: a validly signed webhook of the fake (the exact body and its header). */
export function fakeBillingWebhookRequest(event: Record<string, unknown>, secret = BILLING_FAKE_TEST_SECRET): { body: string; headers: Headers } {
  const body = JSON.stringify(event);
  return { body, headers: new Headers({ [BILLING_FAKE_SIGNATURE_HEADER]: signFakeBillingWebhook(body, secret), "content-type": "application/json" }) };
}

export type FakeBillingProvider = BillingProvider & {
  /** Tests: the next charges are declined with this code (null = approved again). */
  declineNext(code: string | null): void;
  charges(): { idempotencyKey: string; amountAgorot: number }[];
};

export function createFakeBillingProvider(options: { webhookSecret?: string } = {}): FakeBillingProvider {
  const secret = options.webhookSecret ?? (process.env.NODE_ENV === "test" ? BILLING_FAKE_TEST_SECRET : null);
  const charged = new Map<string, { id: string; amountAgorot: number }>();
  let decline: string | null = null;
  let counter = 0;
  return {
    code: "fake",
    pageHosts: BILLING_FAKE_PAGE_HOSTS,
    async createMethodPage(request) {
      // the fake "saves" a method at once: a token bound to the request, the display details of a test card
      return {
        providerPageId: `fake_page_${request.requestId}`,
        hostedUrl: null,
        saved: { token: `fake_tok_${request.requestId}`, last4: "4242", expMonth: 12, expYear: 2030 },
      };
    },
    async chargeToken(request) {
      const known = charged.get(request.idempotencyKey);
      if (known) return { ok: true, providerPaymentId: known.id };
      if (!/^fake_tok_/.test(request.token)) return { ok: false, code: "token_unknown", final: true };
      if (!Number.isSafeInteger(request.amountAgorot) || request.amountAgorot < 1) return { ok: false, code: "amount", final: true };
      if (decline) return { ok: false, code: decline, final: true };
      counter += 1;
      const id = `fake_charge_${counter}`;
      charged.set(request.idempotencyKey, { id, amountAgorot: request.amountAgorot });
      return { ok: true, providerPaymentId: id };
    },
    async verifyWebhook(input): Promise<BillingWebhookVerdict> {
      if (secret === null || !signatureMatches(input.headers.get(BILLING_FAKE_SIGNATURE_HEADER), input.body, secret)) return { ok: false };
      const event = readEvent(input.body);
      return event ? { ok: true, event } : { ok: false };
    },
    declineNext(code) {
      decline = code;
    },
    charges() {
      return [...charged.entries()].map(([idempotencyKey, c]) => ({ idempotencyKey, amountAgorot: c.amountAgorot }));
    },
  };
}

export type FakePlatformInvoiceProvider = PlatformInvoiceProvider & {
  issued(): PlatformInvoice[];
  emails(): { documentId: string; to: string }[];
};

export function createFakePlatformInvoiceProvider(): FakePlatformInvoiceProvider {
  const invoices = new Map<string, { documentId: string; invoice: PlatformInvoice }>();
  const sent: { documentId: string; to: string }[] = [];
  return {
    code: "fake",
    async issue(invoice) {
      const known = invoices.get(invoice.invoiceId);
      if (known) return { ok: true, documentId: known.documentId };
      const documentId = `fake_invoice_${invoice.number}`;
      invoices.set(invoice.invoiceId, { documentId, invoice });
      while (invoices.size > 100) invoices.delete(invoices.keys().next().value as string);
      return { ok: true, documentId };
    },
    async email(documentId, to) {
      sent.push({ documentId, to });
      if (sent.length > 100) sent.shift();
      return true;
    },
    issued: () => [...invoices.values()].map((v) => v.invoice),
    emails: () => [...sent],
  };
}
