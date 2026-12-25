// BIL-02..BIL-07: the billing screen's data as public.billing_summary and public.billing_quote answer them.

import { z } from "zod";

const requestSchema = z.object({
  id: z.string(),
  kind: z.enum(["setup", "charge"]),
  purpose: z.string(),
  status: z.string(),
  total_agorot: z.number().nullable(),
  period_start: z.string().nullable(),
  period_end: z.string().nullable(),
  plan_key: z.string().nullable(),
  seats: z.number().nullable(),
  hosted_url: z.string().nullable(),
  error_code: z.string().nullable(),
  created_at: z.string(),
});

const invoiceSchema = z.object({
  number: z.number(),
  issued_on: z.string(),
  description: z.string(),
  net_agorot: z.number(),
  vat_rate_bp: z.number(),
  vat_agorot: z.number(),
  total_agorot: z.number(),
  status: z.string(),
  emailed: z.boolean(),
});

export const billingSummarySchema = z.object({
  allowed: z.literal(true),
  owner: z.boolean(),
  open: z.boolean(),
  today: z.string(),
  seats_in_use: z.number(),
  subscription: z.object({
    plan_key: z.string().nullable(),
    status: z.string().nullable(),
    billing_cycle: z.string().nullable(),
    seats: z.number().nullable(),
    paid: z.boolean(),
    period_start: z.string().nullable(),
    period_end: z.string().nullable(),
  }),
  // BIL-10 (owner (494) ב): the scheduled cancel, the end of the paid period and the read-only days
  can_cancel: z.boolean(),
  cancellation: z
    .object({
      state: z.enum(["scheduled", "read_only", "closed"]),
      automatic: z.boolean(),
      period_end: z.string().nullable(),
      closes_on: z.string().nullable(),
      can_withdraw: z.boolean(),
    })
    .nullable(),
  method: z.object({ last4: z.string(), exp_month: z.number(), exp_year: z.number(), set_at: z.string() }).nullable(),
  next: z.object({ plan_key: z.string().nullable(), seats: z.number().nullable(), billing_cycle: z.string().nullable() }).nullable(),
  requests: z.array(requestSchema),
  invoices: z.array(invoiceSchema),
});

export type BillingSummary = z.infer<typeof billingSummarySchema>;
export type BillingRequest = z.infer<typeof requestSchema>;

export function parseBillingSummary(data: unknown): BillingSummary | null {
  const parsed = billingSummarySchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export const quoteSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({ allowed: z.literal(true), refused: z.string(), seats_in_use: z.number().optional() }),
  z.object({
    allowed: z.literal(true),
    action: z.enum(["purchase", "seats", "upgrade", "schedule", "none"]),
    plan_key: z.string(),
    billing_cycle: z.string(),
    seats: z.number(),
    vat_rate_bp: z.number(),
    net_agorot: z.number(),
    vat_agorot: z.number(),
    total_agorot: z.number(),
    period_start: z.string(),
    period_end: z.string(),
    starts_on: z.string().nullable().optional(),
    days_left: z.number().optional(),
    total_days: z.number().optional(),
    next_period_net: z.number().nullable(),
    // BIL-13 storage add-ons, delta review 4: a purchase never carries an add-on over
    storage_addon_dropped_gb: z.number().nullable().optional(),
  }),
]);
export type BillingQuote = z.infer<typeof quoteSchema>;

export const PURPOSE_LABELS: Record<string, string> = {
  method: "אמצעי תשלום",
  purchase: "רכישת חבילה",
  seats: "משתמשים נוספים",
  upgrade: "שדרוג חבילה",
  renewal: "חידוש",
  // SMS-04 / BIL-13 (owner (510) א)
  sms_pack: "חבילת SMS",
  whatsapp_pack: "טעינת ארנק WhatsApp",
  // BIL-13 (owner (822) א)
  ai_pack: "חבילת קרדיטי AI",
  storage_addon: "תוספת אחסון",
};

export const STATUS_LABELS: Record<string, string> = {
  pending: "בטיפול",
  page_ready: "ממתין לדף התשלום",
  saved: "נשמר",
  paid: "שולם",
  failed: "לא עבר",
  unrecorded: "בבדיקה מול ספק הסליקה",
  released: "לא חויב",
};
