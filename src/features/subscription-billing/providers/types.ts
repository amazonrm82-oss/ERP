// BIL-03, BIL-04, BIL-07 (owner (419) א): Mexuz's OWN billing of the businesses: the clearing provider that saves a business's
// payment method and charges it by token (Grow, once its keys exist), and the platform invoice provider for Mexuz's invoice
// of every charge. Not the business's payment links (src/features/payment-links/) and not its accounting documents
// (src/features/invoicing/): those are the business's money, this is Mexuz's.
//
// The payment page is ALWAYS the provider's own hosted page: nothing here carries the digits of a card, its security code or a
// typed expiry. A saved method is the provider's token (kept only as INT-02 ciphertext) with the last four digits and the
// expiry for display. tests/unit/subscription-billing-rules.test.ts refuses card fields in this folder.
//
// A real adapter charges only from the OPS-04 worker (job kind billing.charge); the payment-method page is asked by a direct
// server call at the owner's click (method-server.ts, owner (461) ב), and events arrive by the signed webhook. Its secrets are
// the platform's and are read only in providers/select.ts.

export const BILLING_PROVIDER_CODES = ["fake"] as const;
export type BillingProviderCode = (typeof BILLING_PROVIDER_CODES)[number];

/** The provider's token of a saved method, plain only in the worker's memory for one call. */
export type SavedMethod = { token: string; last4: string; expMonth: number; expYear: number };

/** The hosted page that saves a method; the fake saves one at once and answers it (no page anywhere). */
export type MethodPage = { providerPageId: string; hostedUrl: string | null; saved: SavedMethod | null };

export type MethodPageRequest = { requestId: string; organizationId: string };

/** A charge of a saved token. The idempotency key is the billing request's id, so a retry never charges twice. */
export type TokenCharge = { idempotencyKey: string; token: string; amountAgorot: number; currency: "ILS"; description: string };
export type TokenChargeAnswer = { ok: true; providerPaymentId: string } | { ok: false; code: string; final: boolean };

/** A webhook event after its signature was checked: ids, codes and, for a saved method, the token. */
export type BillingWebhookEvent = {
  eventId: string;
  type: "token.saved" | "charge.succeeded" | "charge.failed";
  requestId: string;
  providerPaymentId: string | null;
  amountAgorot: number | null;
  currency: string | null;
  saved: SavedMethod | null;
};

export type BillingWebhookVerdict = { ok: true; event: BillingWebhookEvent } | { ok: false };

export interface BillingProvider {
  readonly code: BillingProviderCode;
  /** Review 7: the only hosts its payment page may be on (the database keeps the same list, app.billing_page_hosts). */
  readonly pageHosts: readonly string[];
  createMethodPage(request: MethodPageRequest): Promise<MethodPage>;
  chargeToken(request: TokenCharge): Promise<TokenChargeAnswer>;
  /** The signature is checked over the exact body; an invalid one is refused before the database. */
  verifyWebhook(input: { headers: Headers; body: string }): Promise<BillingWebhookVerdict>;
}

/** Mexuz's invoice of a charge, as the platform invoice provider takes it. */
export type PlatformInvoice = {
  invoiceId: string;
  number: number;
  issuedOn: string;
  businessName: string;
  businessTaxId: string | null;
  description: string;
  netAgorot: number;
  vatRateBp: number;
  vatAgorot: number;
  totalAgorot: number;
  currency: "ILS";
};

export interface PlatformInvoiceProvider {
  readonly code: BillingProviderCode;
  /** The invoice id is the idempotency key. */
  issue(invoice: PlatformInvoice): Promise<{ ok: true; documentId: string } | { ok: false; code: string; final: boolean }>;
  /** Emails the issued invoice to the business's owner. */
  email(documentId: string, to: string): Promise<boolean>;
}
