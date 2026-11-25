// SUB-02: the document each recurring billing cycle asks the invoice provider for; LNK-04: the document a payment made
// through a payment link asks for (org_document_settings, owners/admins).

export const RECURRING_CYCLE_DOCUMENTS = ["none", "tax_invoice", "proforma"] as const;
export type RecurringCycleDocument = (typeof RECURRING_CYCLE_DOCUMENTS)[number];

export const RECURRING_CYCLE_DOCUMENT_OPTIONS: { value: RecurringCycleDocument; label: string }[] = [
  { value: "none", label: "לא להפיק אוטומטית (משימה לנציג בלבד)" },
  { value: "tax_invoice", label: "חשבונית מס" },
  { value: "proforma", label: "חשבונית עסקה" },
];

export function isRecurringCycleDocument(value: unknown): value is RecurringCycleDocument {
  return typeof value === "string" && (RECURRING_CYCLE_DOCUMENTS as readonly string[]).includes(value);
}

export const PAYMENT_LINK_DOCUMENTS = ["none", "receipt", "invoice_receipt"] as const;
export type PaymentLinkDocument = (typeof PAYMENT_LINK_DOCUMENTS)[number];

export const PAYMENT_LINK_DOCUMENT_OPTIONS: { value: PaymentLinkDocument; label: string }[] = [
  { value: "none", label: "לא להפיק אוטומטית" },
  { value: "receipt", label: "קבלה" },
  { value: "invoice_receipt", label: "חשבונית מס/קבלה" },
];

export function isPaymentLinkDocument(value: unknown): value is PaymentLinkDocument {
  return typeof value === "string" && (PAYMENT_LINK_DOCUMENTS as readonly string[]).includes(value);
}
