// TEMP-DOC06-PROBE: the probe's step names and shapes, shared by the server steps and the page (no server code here).
// Remove after DOC-06 sandbox checks are verified.

export const PROBE_STEPS = [
  "client_create",
  "invoice",
  "invoice_read",
  "receipt",
  "receipt_retry",
  "receipt_read",
  "invoice_pdf",
  "receipt_pdf",
  "receipt_name",
  "receipt_name_read",
  "invoice_fields",
  "invoice_fields_read",
  "invoice_fields_pdf",
  "client_delete",
  "client_deactivate",
] as const;
export type ProbeStepKey = (typeof PROBE_STEPS)[number];

export const PROBE_STEP_TITLES: Record<ProbeStepKey, string> = {
  client_create: "(א) יצירת לקוח בדיקה",
  invoice: "(ב) הפקת חשבונית מס (305)",
  invoice_read: "(ד) קריאת החשבונית",
  receipt: "(ג) הפקת קבלה (400) עם צ'ק בלי מספר חשבון, בנק \"12\"",
  receipt_retry: "(ג) ניסיון שני: אותה קבלה עם מספר חשבון 123456",
  receipt_read: "(ד) קריאת הקבלה",
  invoice_pdf: "(ה) PDF של החשבונית",
  receipt_pdf: "(ה) PDF של הקבלה",
  receipt_name: "(ז) קבלה שנייה: צ'ק עם שם הבנק בעברית (\"בנק הפועלים\") ומספר חשבון",
  receipt_name_read: "(ז) קריאת הקבלה השנייה: איך חזר שם הבנק",
  invoice_fields: "(ח) חשבונית מס שלישית (1 ₪) עם שדות מועמדים שאולי לא מודפסים, בלי remarks",
  invoice_fields_read: "(ח) קריאת החשבונית השלישית: אילו שדות נשמרו",
  invoice_fields_pdf: "(ח) PDF של החשבונית השלישית (לבדיקה בעין)",
  client_delete: "(ו) מחיקת לקוח הבדיקה",
  client_deactivate: "(ו) השבתת לקוח הבדיקה (active: false)",
};

/** ok = Morning did it; refused = Morning answered no; failed = no answer we could use; skipped = not run. */
export type ProbeOutcome = "ok" | "refused" | "failed" | "skipped" | "aborted";
export type ProbeStep = { key: ProbeStepKey; outcome: ProbeOutcome; status: number | null; fields: [string, string][] };
export type ProbeReport = { steps: ProbeStep[]; clientId: string | null; documentIds: string[]; pdfLinks: { label: string; url: string }[] };
