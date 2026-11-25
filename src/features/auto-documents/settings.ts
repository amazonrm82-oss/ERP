// SUB-02: the document each recurring billing cycle asks the invoice provider for (org_document_settings, owners/admins).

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
