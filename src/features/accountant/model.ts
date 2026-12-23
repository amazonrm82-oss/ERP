import { z } from "zod";

import { DOCUMENT_TYPE_LABELS, isDocumentType } from "@/features/documents/schema";
import { isCalendarDate } from "@/lib/calendar-date";
import { isPaymentMethod, isPaymentStatus, PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from "@/features/payments/schema";

// CHN-03: what the accountant's definer functions answer, and how the screens and exports word it. Pure, unit tested.

/** Why a read answered nothing (app.accountant_gate). */
export const ACCOUNTANT_REASONS = ["none", "mfa", "closed", "plan"] as const;
export type AccountantReason = (typeof ACCOUNTANT_REASONS)[number];

export const ACCOUNTANT_REASON_TEXT: Record<AccountantReason, string> = {
  none: "אין לכם גישה לעסק הזה כרואה חשבון. אם הגישה בוטלה, בקשו מבעל העסק הזמנה חדשה.",
  mfa: "הגישה כרואה חשבון דורשת כניסה עם אימות דו-שלבי.",
  closed: "העסק סגור כרגע, ולכן אין גישה לנתונים שלו.",
  plan: "החבילה של העסק לא כוללת את הנתונים האלה כרגע.",
};

const reasonSchema = z.enum(ACCOUNTANT_REASONS);
const refused = z.object({ allowed: z.literal(false), reason: reasonSchema });
const money = z.coerce.number().int();
const customerSchema = z
  .object({ kind: z.enum(["company", "contact"]), id: z.string(), name: z.string().nullable(), tax_id: z.string().nullable() })
  .nullable();
export type AccountantCustomer = z.infer<typeof customerSchema>;

const documentSchema = z.object({
  id: z.string(),
  type: z.string(),
  number: z.string().nullable(),
  date: z.string(),
  due_date: z.string().nullable(),
  amount: money,
  net: money.nullable(),
  vat: money.nullable(),
  vat_rate_bp: z.number().nullable(),
  currency: z.string(),
  status: z.string(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  allocation_number: z.string().nullable(),
  provider: z.boolean(),
  imported: z.boolean(),
  proforma_number: z.string().nullable(),
  original_number: z.string().nullable(),
  state: z.string().nullable(),
  balance: money.nullable(),
  files: z.coerce.number().int(),
  customer: customerSchema,
});
export type AccountantDocument = z.infer<typeof documentSchema>;

const refundSchema = z.object({ refunded_on: z.string(), amount: money, method: z.string(), reference: z.string().nullable(), status: z.string() });
const paymentSchema = z.object({
  id: z.string(),
  paid_on: z.string(),
  amount: money,
  currency: z.string(),
  method: z.string(),
  installments: z.number().nullable(),
  reference: z.string().nullable(),
  status: z.string(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
  is_advance: z.boolean(),
  cheque_number: z.string().nullable(),
  cheque_bank: z.string().nullable(),
  cheque_bank_name: z.string().nullable(),
  cheque_branch: z.string().nullable(),
  cheque_due_date: z.string().nullable(),
  cheque_status: z.string().nullable(),
  refunded: money,
  refunds: z.array(refundSchema),
  allocations: z.array(z.object({ document_type: z.string(), document_number: z.string().nullable(), amount: money })),
  files: z.coerce.number().int(),
  customer: customerSchema,
});
export type AccountantPayment = z.infer<typeof paymentSchema>;

const documentsAnswer = z.union([
  refused,
  z.object({ allowed: z.literal(true), from: z.string(), to: z.string(), more: z.boolean(), documents: z.array(documentSchema) }),
]);
const paymentsAnswer = z.union([
  refused,
  z.object({ allowed: z.literal(true), from: z.string(), to: z.string(), more: z.boolean(), payments: z.array(paymentSchema) }),
]);
const customersAnswer = z.union([
  refused,
  z.object({
    allowed: z.literal(true),
    more: z.boolean(),
    customers: z.array(z.object({ kind: z.enum(["company", "contact"]), id: z.string(), name: z.string().nullable(), tax_id: z.string().nullable() })),
  }),
]);
export type AccountantDocuments = z.infer<typeof documentsAnswer>;
export type AccountantPayments = z.infer<typeof paymentsAnswer>;
export type AccountantCustomers = z.infer<typeof customersAnswer>;

export const parseAccountantDocuments = (raw: unknown): AccountantDocuments => documentsAnswer.parse(raw);
export const parseAccountantPayments = (raw: unknown): AccountantPayments => paymentsAnswer.parse(raw);
export const parseAccountantCustomers = (raw: unknown): AccountantCustomers => customersAnswer.parse(raw);

/** The ledger answer: refused, a customer not of this business, or BAL-01's full view with the customer. */
export function ledgerRefusal(raw: unknown): { reason: AccountantReason } | { notFound: true } | null {
  const r = refused.safeParse(raw);
  if (r.success) return { reason: r.data.reason };
  const missing = z.object({ allowed: z.literal(true), found: z.literal(false) }).safeParse(raw);
  return missing.success ? { notFound: true } : null;
}

// the accountant's home: invitations to their sign-in email, and the businesses they hold a grant in
const homeSchema = z.object({
  invitations: z.array(z.object({ id: z.string(), organization_id: z.string(), name: z.string(), invited_at: z.string(), expires_at: z.string() })),
  businesses: z.array(
    z.object({ id: z.string(), organization_id: z.string(), name: z.string(), accepted_at: z.string(), reason: z.enum(["closed", "plan"]).nullable() }),
  ),
});
export type AccountantHome = z.infer<typeof homeSchema>;
export const parseAccountantHome = (raw: unknown): AccountantHome => homeSchema.parse(raw);

/** A document's pay state (public.money_allocation_state), in words; none / unknown = empty. */
export const DOCUMENT_STATE_LABELS: Record<string, string> = {
  paid: "שולם",
  partial: "שולם חלקית",
  unpaid: "לא שולם",
  paid_on_issue: "שולם בהפקה",
  transferred: "הועבר לחשבונית",
};

export const documentTypeLabel = (type: string) => (isDocumentType(type) ? DOCUMENT_TYPE_LABELS[type] : type);
export const paymentMethodLabel = (method: string) => (isPaymentMethod(method) ? PAYMENT_METHOD_LABELS[method] : method);
export const paymentStatusLabel = (status: string) => (isPaymentStatus(status) ? PAYMENT_STATUS_LABELS[status] : status);
export const documentStatusLabel = (status: string) => (status === "cancelled" ? "בוטל" : "פעיל");

/** Agorot as a plain amount for an export cell (1234 -> "12.34", -50 -> "-0.50"); null -> "". */
export function amountCell(agorot: number | null | undefined): string {
  if (agorot === null || agorot === undefined) return "";
  const sign = agorot < 0 ? "-" : "";
  const abs = Math.abs(agorot);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export const DOCUMENT_EXPORT_HEADER = [
  "סוג", "מספר", "תאריך", "תאריך לתשלום", "לקוח", "מספר עוסק / ת\"ז", "לפני מע\"מ", "מע\"מ", "סה\"כ", "מטבע", "מספר הקצאה",
  "מצב תשלום", "יתרה", "סטטוס", "סיבת ביטול",
];

export function documentExportRow(doc: AccountantDocument): string[] {
  return [
    documentTypeLabel(doc.type),
    doc.number ?? "",
    doc.date,
    doc.due_date ?? "",
    doc.customer?.name ?? "",
    doc.customer?.tax_id ?? "",
    amountCell(doc.net),
    amountCell(doc.vat),
    amountCell(doc.amount),
    doc.currency,
    doc.allocation_number ?? "",
    doc.state ? (DOCUMENT_STATE_LABELS[doc.state] ?? "") : "",
    doc.state && DOCUMENT_STATE_LABELS[doc.state] && doc.balance !== null ? amountCell(doc.balance) : "",
    documentStatusLabel(doc.status) + (doc.imported ? " (מיובא)" : ""),
    doc.cancel_reason ?? "",
  ];
}

export const PAYMENT_EXPORT_HEADER = [
  "תאריך", "לקוח", "מספר עוסק / ת\"ז", "אמצעי", "תשלומים", "אסמכתא", "סכום", "הוחזר", "מטבע", "סטטוס", "מספר צ'ק", "בנק", "סניף",
  "תאריך פירעון", "שויך למסמכים", "סיבת ביטול",
];

export function paymentExportRow(pay: AccountantPayment): string[] {
  return [
    pay.paid_on,
    pay.customer?.name ?? "",
    pay.customer?.tax_id ?? "",
    paymentMethodLabel(pay.method),
    pay.installments === null ? "" : String(pay.installments),
    pay.reference ?? "",
    amountCell(pay.amount),
    pay.refunded > 0 ? amountCell(pay.refunded) : "",
    pay.currency,
    paymentStatusLabel(pay.status),
    pay.cheque_number ?? "",
    pay.cheque_bank_name ?? pay.cheque_bank ?? "",
    pay.cheque_branch ?? "",
    pay.cheque_due_date ?? "",
    pay.allocations.map((a) => `${documentTypeLabel(a.document_type)} ${a.document_number ?? ""} (${amountCell(a.amount)})`.replace(/\s+\(/, " (")).join("; "),
    pay.cancel_reason ?? "",
  ];
}

export const ACCOUNTANT_TABS = ["documents", "payments", "ledger"] as const;
export type AccountantTab = (typeof ACCOUNTANT_TABS)[number];
export const isAccountantTab = (value: unknown): value is AccountantTab => typeof value === "string" && (ACCOUNTANT_TABS as readonly string[]).includes(value);

/** The default period: from the first day of last year to today (an accountant works by tax year). */
export function accountantPeriod(today: string, from?: string | null, to?: string | null): { from: string; to: string } {
  const end = to && isCalendarDate(to) ? to : today;
  const start = from && isCalendarDate(from) ? from : `${Number(end.slice(0, 4)) - 1}-01-01`;
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

/** The settings card's state of a grant row. */
export function grantState(row: { accepted_at: string | null; revoked_at: string | null; invite_expires_at: string }, now: Date = new Date()): "active" | "pending" | "expired" | "ended" {
  if (row.revoked_at) return "ended";
  if (row.accepted_at) return "active";
  return new Date(row.invite_expires_at).getTime() > now.getTime() ? "pending" : "expired";
}

export const GRANT_REASON_LABELS: Record<string, string> = {
  manual: "בוטלה בידי העסק",
  left: "רואה החשבון עזב",
  declined: "ההזמנה נדחתה",
  expired: "ההזמנה פגה",
};

/** Review: an export never goes out cut short; the list hit its cap (`more`) or the ledger its 500 lines (`truncated`). */
export const EXPORT_CUT_SHORT_TEXT = "יש בתקופה הזאת יותר שורות ממה שאפשר לייצא בקובץ אחד, והקובץ היה יוצא חלקי. קצרו את טווח התאריכים ונסו שוב.";

export function exportCutShort(answer: { more?: boolean; truncated?: boolean }): string | null {
  return answer.more === true || answer.truncated === true ? EXPORT_CUT_SHORT_TEXT : null;
}

