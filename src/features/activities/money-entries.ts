// DOC-04 (owner, 21 October 2026): the entries the database writes when a document is recorded or cancelled and when a
// payment is received or cancelled (app.accounting_documents_timeline / app.payments_timeline, migration money_timeline).
// The stored body is the text: type and number, or the payment method; never an amount. Since the owner's second answers
// (25 October 2026, migration payment_timeline_states) a payment that fails or is refunded is written too.

export const MONEY_ENTRY_KINDS = [
  "document_recorded",
  "document_cancelled",
  "payment_received",
  "payment_cancelled",
  "payment_failed",
  "payment_refunded",
] as const;

// LNK-05 (migration payment_link_outcomes): a payment link failed, expired unpaid, or the customer opened its page and did not
// pay within 24 hours; the body is the link's title (type and number), never the customer or the amount. Guarded by their own
// trigger (app.activities_payment_link_entry_guard).
export const PAYMENT_LINK_ENTRY_KINDS = ["payment_link_failed", "payment_link_expired", "payment_link_abandoned"] as const;

export type MoneyEntryKind = (typeof MONEY_ENTRY_KINDS)[number] | (typeof PAYMENT_LINK_ENTRY_KINDS)[number];
const ENTRY_KINDS: readonly string[] = [...MONEY_ENTRY_KINDS, ...PAYMENT_LINK_ENTRY_KINDS];

/** The kind of a document or payment entry (always a system entry), or null for any other entry. */
export function moneyEntryKind(type: string, kind: string | null): MoneyEntryKind | null {
  return type === "system" && kind !== null && ENTRY_KINDS.includes(kind) ? (kind as MoneyEntryKind) : null;
}

/** The entry's label on the timeline. */
export function moneyEntryLabel(kind: MoneyEntryKind): string {
  if (kind.startsWith("payment_link_")) return "קישור תשלום";
  return kind.startsWith("document_") ? "מסמך" : "תשלום";
}
