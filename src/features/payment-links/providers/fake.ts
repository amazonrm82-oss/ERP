import { createHmac, timingSafeEqual } from "node:crypto";

import type {
  PaymentPage,
  PaymentProvider,
  PaymentStatusAnswer,
  PaymentWebhookEvent,
  PaymentWebhookStatus,
  ProviderLinkStatus,
  RecurringWebhookEvent,
  RecurringWebhookVerdict,
  SavedCard,
  WebhookVerdict,
} from "./types";

/**
 * LNK-01: the fake adapter. It charges nothing, opens no page and calls no network. It keeps what it was asked in memory
 * of this server process, so tests can drive a link through paid or failed. Chosen only by PAYMENT_LINKS_PROVIDER=fake and
 * never on a Vercel production or preview deployment (select.ts).
 *
 * The provider id of a fake link is fixed by the link itself, `fake_<link id>`: the database writes the same id when the
 * link is made (app.payment_links_check), so no person's request ever writes a provider id.
 */
export function fakePaymentLinkId(linkId: string): string {
  return `fake_${linkId}`;
}

/** The header the fake's webhook is signed in: HMAC-SHA256 of the exact body, hex. */
export const FAKE_SIGNATURE_HEADER = "x-fake-signature";

type Link = { status: ProviderLinkStatus; amountAgorot: number; paidAgorot: number | null; paymentId: string | null; installments: number | null };

// LNK-05: "opened" = the customer opened the page (an event, not a link state)
const STATUSES: readonly PaymentWebhookStatus[] = ["pending", "paid", "failed", "expired", "cancelled", "opened"];

export function signFakeWebhook(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

/**
 * SUB-06/07 (review 9): the fake's recurring-charge webhook signs its own domain text, so a payment-link event's signature
 * (LNK-04) never passes as a recurring one, nor the other way round.
 */
export function signFakeRecurringWebhook(body: string, secret: string): string {
  return createHmac("sha256", secret).update(`mexuz-fake-recurring|${body}`, "utf8").digest("hex");
}

function signatureMatches(given: string | null, body: string, secret: string, sign: (body: string, secret: string) => string = signFakeWebhook): boolean {
  if (!given || !/^[0-9a-f]{64}$/.test(given)) return false;
  const wanted = Buffer.from(sign(body, secret), "hex");
  return timingSafeEqual(Buffer.from(given, "hex"), wanted);
}

function readEvent(body: string): PaymentWebhookEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const eventId = v.event_id;
  if (typeof eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(eventId)) return null;
  const id = v.link_id;
  const status = v.status;
  if (typeof id !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return null;
  if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) return null;
  const whole = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null);
  return {
    eventId,
    providerLinkId: id,
    status: status as PaymentWebhookStatus,
    paidAgorot: whole(v.paid_agorot),
    currency: typeof v.currency === "string" && /^[A-Z]{3}$/.test(v.currency) ? v.currency : null,
    providerPaymentId: typeof v.payment_id === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(v.payment_id) ? v.payment_id : null,
    installments: whole(v.installments),
  };
}

/** SUB-07: the host of the fake's hosted card page (an address that resolves nowhere: the fake has no real page). */
export const FAKE_PAGE_HOST = "pay.fake-payments.invalid";
/** SUB-07: the fake's token of a setup request: `fake_tok_<setup id>`, the same in every process. */
export function fakeTokenFor(setupId: string): string {
  return `fake_tok_${setupId}`;
}
/**
 * SUB-08: the fake declines a charge whose amount in agorot ends in 51 (code card_declined, final), and gives no answer
 * (a throw) for one ending in 52, so tests reach the decline and the "no answer" paths without a real card.
 */
export const FAKE_DECLINE_SUFFIX = 51;
export const FAKE_NO_ANSWER_SUFFIX = 52;

const RECURRING_TYPES: readonly RecurringWebhookEvent["type"][] = ["token.saved", "charge.succeeded", "charge.failed"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function readRecurringEvent(body: string): RecurringWebhookEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const ref = /^[A-Za-z0-9_.:-]{1,128}$/;
  if (typeof v.event_id !== "string" || !ref.test(v.event_id)) return null;
  if (typeof v.type !== "string" || !(RECURRING_TYPES as readonly string[]).includes(v.type)) return null;
  if (typeof v.reference !== "string" || !UUID.test(v.reference)) return null;
  const organizationId = typeof v.organization_id === "string" && UUID.test(v.organization_id) ? v.organization_id : null;
  const whole = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null);
  let saved: SavedCard | null = null;
  if (v.type === "token.saved") {
    const card = v.card as Record<string, unknown> | undefined;
    if (!card || typeof card !== "object") return null;
    const month = whole(card.exp_month);
    const year = whole(card.exp_year);
    if (typeof card.token !== "string" || !ref.test(card.token)) return null;
    if (typeof card.last4 !== "string" || !/^[0-9]{4}$/.test(card.last4)) return null;
    if (month === null || month < 1 || month > 12 || year === null || year < 2000 || year > 2100) return null;
    saved = { token: card.token, last4: card.last4, expMonth: month, expYear: year };
    // the business the page was made for (the provider echoes it); the token is bound to it (review 6)
    if (!organizationId) return null;
  }
  return {
    eventId: v.event_id,
    type: v.type as RecurringWebhookEvent["type"],
    reference: v.reference,
    organizationId,
    saved,
    providerPaymentId: typeof v.payment_id === "string" && ref.test(v.payment_id) ? v.payment_id : null,
    amountAgorot: whole(v.amount_agorot),
    currency: typeof v.currency === "string" && /^[A-Z]{3}$/.test(v.currency) ? v.currency : null,
  };
}

/** TEST ONLY: a validly signed recurring-charge webhook of the fake (the exact body and its signature header). */
export function fakeRecurringWebhookRequest(
  event: {
    eventId: string;
    type: RecurringWebhookEvent["type"];
    reference: string;
    organizationId?: string;
    last4?: string;
    expMonth?: number;
    expYear?: number;
    paymentId?: string;
    amountAgorot?: number;
  },
  secret: string = FAKE_WEBHOOK_DEFAULT_SECRET,
): { body: string; headers: Headers } {
  const body = JSON.stringify({
    event_id: event.eventId,
    type: event.type,
    reference: event.reference,
    ...(event.organizationId === undefined ? {} : { organization_id: event.organizationId }),
    ...(event.type === "token.saved"
      ? { card: { token: fakeTokenFor(event.reference), last4: event.last4 ?? "4242", exp_month: event.expMonth ?? 12, exp_year: event.expYear ?? 2030 } }
      : {}),
    ...(event.paymentId === undefined ? {} : { payment_id: event.paymentId }),
    ...(event.amountAgorot === undefined ? {} : { amount_agorot: event.amountAgorot, currency: "ILS" }),
  });
  return { body, headers: new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeRecurringWebhook(body, secret), "content-type": "application/json" }) };
}

/**
 * The secret the fake's tests sign with. Review 7: it is no public default: outside the test runner (NODE_ENV=test) a fake
 * without FAKE_PAYMENTS_WEBHOOK_SECRET accepts no webhook at all.
 */
export const FAKE_WEBHOOK_DEFAULT_SECRET = "fake-payments-secret";

/**
 * TEST ONLY: a validly signed webhook of the fake, as the route receives it (the exact body and its signature header).
 * The event carries ids and codes only.
 */
export function fakeWebhookRequest(
  event: { eventId: string; providerLinkId: string; status: PaymentWebhookStatus; paidAgorot?: number; currency?: string; providerPaymentId?: string; installments?: number },
  secret: string = FAKE_WEBHOOK_DEFAULT_SECRET,
): { body: string; headers: Headers } {
  const body = JSON.stringify({
    event_id: event.eventId,
    link_id: event.providerLinkId,
    status: event.status,
    ...(event.paidAgorot === undefined ? {} : { paid_agorot: event.paidAgorot }),
    ...(event.currency === undefined ? {} : { currency: event.currency }),
    ...(event.providerPaymentId === undefined ? {} : { payment_id: event.providerPaymentId }),
    ...(event.installments === undefined ? {} : { installments: event.installments }),
  });
  return { body, headers: new Headers({ [FAKE_SIGNATURE_HEADER]: signFakeWebhook(body, secret), "content-type": "application/json" }) };
}

export type FakePaymentProvider = PaymentProvider & {
  /** Tests: the payer paid (or failed) at the fake's page. */
  settle(providerLinkId: string, status: Exclude<ProviderLinkStatus, "pending">, installments?: number): void;
};

export function createFakePaymentProvider(options: { webhookSecret?: string } = {}): FakePaymentProvider {
  const secret: string | null = options.webhookSecret ?? (process.env.NODE_ENV === "test" ? FAKE_WEBHOOK_DEFAULT_SECRET : null);
  const links = new Map<string, Link>();
  const charges = new Map<string, string>();
  const refunds = new Map<string, string>();
  let counter = 0;

  return {
    code: "fake",
    async createPaymentPage(request): Promise<PaymentPage> {
      const providerLinkId = fakePaymentLinkId(request.linkId);
      if (!links.has(providerLinkId)) {
        links.set(providerLinkId, { status: "pending", amountAgorot: request.amountAgorot, paidAgorot: null, paymentId: null, installments: null });
      }
      // no page of ours and no page anywhere: the fake has no address to send a payer to
      return { providerLinkId, hostedUrl: null };
    },
    async getStatus(providerLinkId): Promise<PaymentStatusAnswer> {
      const link = links.get(providerLinkId);
      if (!link) return { status: "expired", paidAgorot: null, providerPaymentId: null, installments: null };
      return { status: link.status, paidAgorot: link.paidAgorot, providerPaymentId: link.paymentId, installments: link.installments };
    },
    async refund(request) {
      // LNK-07: the same key answers the same refund (a retry never refunds twice)
      const known = refunds.get(request.idempotencyKey);
      if (known) return { ok: true, providerRefundId: known };
      if (!Number.isSafeInteger(request.amountAgorot) || request.amountAgorot < 1) return { ok: false, code: "amount" };
      const link = [...links.values()].find((l) => l.paymentId === request.providerPaymentId);
      if (link) {
        if (link.paidAgorot === null || request.amountAgorot > link.paidAgorot) return { ok: false, code: "not_refundable" };
      } else if (!/^fake_payment_/.test(request.providerPaymentId)) {
        // a payment the fake made in another process is not in this one's memory; the database caps the amount
        return { ok: false, code: "not_refundable" };
      }
      counter += 1;
      const id = `fake_refund_${counter}`;
      refunds.set(request.idempotencyKey, id);
      return { ok: true, providerRefundId: id };
    },
    pageHosts: [FAKE_PAGE_HOST],
    async createTokenPage(request): Promise<PaymentPage> {
      // SUB-07: the page of a setup request; the customer's card comes back by the signed webhook (token.saved)
      return { providerLinkId: `fake_tokpage_${request.setupId}`, hostedUrl: `https://${FAKE_PAGE_HOST}/card/${request.setupId}` };
    },
    async chargeToken(request) {
      // SUB-06: the same key answers the same charge (a retry never charges twice)
      const known = charges.get(request.idempotencyKey);
      if (known) return { ok: true, providerPaymentId: known };
      if (!/^fake_tok_/.test(request.token)) return { ok: false, code: "token_unknown", final: true };
      if (!Number.isSafeInteger(request.amountAgorot) || request.amountAgorot < 1) return { ok: false, code: "amount", final: true };
      if (request.amountAgorot % 100 === FAKE_NO_ANSWER_SUFFIX) throw new Error("no answer");
      if (request.amountAgorot % 100 === FAKE_DECLINE_SUFFIX) return { ok: false, code: "card_declined", final: true };
      counter += 1;
      const id = `fake_charge_${counter}`;
      charges.set(request.idempotencyKey, id);
      return { ok: true, providerPaymentId: id };
    },
    async verifyRecurringWebhook(input): Promise<RecurringWebhookVerdict> {
      if (secret === null || !signatureMatches(input.headers.get(FAKE_SIGNATURE_HEADER), input.body, secret, signFakeRecurringWebhook)) {
        return { ok: false };
      }
      const event = readRecurringEvent(input.body);
      return event ? { ok: true, event } : { ok: false };
    },
    async verifyWebhook(input): Promise<WebhookVerdict> {
      if (secret === null || !signatureMatches(input.headers.get(FAKE_SIGNATURE_HEADER), input.body, secret)) return { ok: false };
      const event = readEvent(input.body);
      return event ? { ok: true, event } : { ok: false };
    },
    settle(providerLinkId, status, installments = 1) {
      const link = links.get(providerLinkId);
      if (!link || link.status !== "pending") return;
      link.status = status;
      if (status === "paid") {
        counter += 1;
        link.paidAgorot = link.amountAgorot;
        link.paymentId = `fake_payment_${counter}`;
        link.installments = installments;
      }
    },
  };
}
