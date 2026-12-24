// ADM-02: the platform billing screen (/admin/billing) over public.platform_billing_requests, platform_billing_invoices
// and platform_billing_businesses (finance and the platform owner; aal2; every read logged). Pure: filters from the
// address, the answers' shapes, Hebrew labels.

import { z } from "zod";

import { paths } from "@/lib/paths";

export const BILLING_VIEWS = { requests: "חיובים", invoices: "חשבוניות", businesses: "מצב לפי עסק" } as const;
export type BillingView = keyof typeof BILLING_VIEWS;

// the request states BIL-02..BIL-07 store (labels as the owner's billing screen shows them, summary.ts)
export const REQUEST_STATUSES = ["unrecorded", "failed", "paid", "pending", "page_ready", "saved", "released"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

// SMS-04 / BIL-13: an SMS pack the owner bought (= public.platform_billing_requests' purpose list)
export const REQUEST_PURPOSES = ["purchase", "seats", "upgrade", "renewal", "method", "sms_pack", "whatsapp_pack", "ai_pack", "storage_addon"] as const;
export type RequestPurpose = (typeof REQUEST_PURPOSES)[number];

export const INVOICE_STATUSES = { pending: "ממתינה להפקה", issued: "הופקה" } as const;
export type InvoiceStatus = keyof typeof INVOICE_STATUSES;

export const BUSINESS_STATES = {
  attention: "דורש טיפול",
  unrecorded: "חיוב בבדיקה",
  failing: "ניסיונות חידוש שלא עברו",
  our_stop: "נעצר בגלל תקלה אצלנו",
  payment_closed: "נסגר בגלל תשלום",
  invoices_pending: "חשבוניות ממתינות",
  no_method: "בלי אמצעי תשלום",
  cancel_stopped: "ביטול נעצר",
} as const;
export type BusinessState = keyof typeof BUSINESS_STATES;

export const BILLING_LIST_LIMIT = 200;

const pick = <T extends string>(value: string | string[] | undefined, allowed: readonly T[]): T | null =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BillingFilters = {
  view: BillingView;
  status: RequestStatus | null;
  purpose: RequestPurpose | null;
  invoiceStatus: InvoiceStatus | null;
  state: BusinessState | null;
  org: string | null;
};

type Params = Record<string, string | string[] | undefined>;

// no state in the address = what needs staff ("attention"); "all" = every business with billing
function businessState(value: string | string[] | undefined): BusinessState | null {
  if (value === undefined) return "attention";
  return pick(value, Object.keys(BUSINESS_STATES) as BusinessState[]);
}

/** The screen's filters from the address; anything unknown is ignored (never sent to the database). */
export function billingFilters(params: Params): BillingFilters {
  const view = pick(params.view, Object.keys(BILLING_VIEWS) as BillingView[]) ?? "requests";
  const org = typeof params.org === "string" && UUID.test(params.org) ? params.org.toLowerCase() : null;
  return {
    view,
    status: view === "requests" ? pick(params.status, REQUEST_STATUSES) : null,
    purpose: view === "requests" ? pick(params.purpose, REQUEST_PURPOSES) : null,
    invoiceStatus: view === "invoices" ? pick(params.status, Object.keys(INVOICE_STATUSES) as InvoiceStatus[]) : null,
    // the business list is across businesses; the default view is what needs staff
    state: view === "businesses" ? businessState(params.state) : null,
    org: view === "businesses" ? null : org,
  };
}

/** The address of the screen with these filters (only what is set). */
export function billingHref(f: Partial<Omit<BillingFilters, "state">> & { state?: BusinessState | "all" | null }): string {
  const query = new URLSearchParams();
  const view = f.view ?? "requests";
  if (view !== "requests") query.set("view", view);
  if (view === "requests" && f.status) query.set("status", f.status);
  if (view === "requests" && f.purpose) query.set("purpose", f.purpose);
  if (view === "invoices" && f.invoiceStatus) query.set("status", f.invoiceStatus);
  if (view === "businesses" && f.state) query.set("state", f.state);
  if (view !== "businesses" && f.org) query.set("org", f.org);
  const text = query.toString();
  return text ? `${paths.adminBilling}?${text}` : paths.adminBilling;
}

const num = z.number();
const counts = z.record(z.string(), num);

const requestSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  business: z.string().nullable(),
  kind: z.string(),
  purpose: z.string(),
  attempt: num,
  status: z.string(),
  plan_key: z.string().nullable(),
  billing_cycle: z.string().nullable(),
  seats: num.nullable(),
  period_start: z.string().nullable(),
  period_end: z.string().nullable(),
  total_agorot: num.nullable(),
  error_code: z.string().nullable(),
  our_side: z.boolean(),
  provider_reported: z.string().nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
  closed_at: z.string().nullable(),
  closed_by_staff: z.boolean(),
});

const invoiceSchema = z.object({
  number: num,
  organization_id: z.string(),
  business_name: z.string(),
  business_exists: z.boolean(),
  purpose: z.string().nullable(),
  issued_on: z.string(),
  description: z.string(),
  net_agorot: num,
  vat_rate_bp: num,
  vat_agorot: num,
  total_agorot: num,
  status: z.string(),
  error_code: z.string().nullable(),
  emailed: z.boolean(),
  requeued: z.boolean(),
});

const businessSchema = z.object({
  organization_id: z.string(),
  business: z.string(),
  org_status: z.string(),
  deleted: z.boolean(),
  plan_key: z.string().nullable(),
  subscription_status: z.string().nullable(),
  billing_cycle: z.string().nullable(),
  seats: num.nullable(),
  period_end: z.string().nullable(),
  cancel_at_period_end: z.boolean(),
  has_method: z.boolean(),
  method_expired: z.boolean(),
  next: z.object({ plan_key: z.string().nullable(), seats: num.nullable(), billing_cycle: z.string().nullable() }).nullable(),
  open_charge: z.string().nullable(),
  failed_tries: num,
  our_stop: z.boolean(),
  payment_closed_at: z.string().nullable(),
  invoices_pending: num,
  last_paid_at: z.string().nullable(),
  // BIL-10 M3: the owner cancelled, the automatic steps stopped; the business is never charged by itself
  cancel_stopped: z.boolean(),
});

const listing = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), more: z.boolean(), counts: counts.optional() });

export type PlatformBillingRequest = z.infer<typeof requestSchema>;
export type PlatformBillingInvoice = z.infer<typeof invoiceSchema>;
export type PlatformBillingBusiness = z.infer<typeof businessSchema>;
export type Listing<T> = { items: T[]; more: boolean; counts: Record<string, number> };

const parse =
  <T extends z.ZodTypeAny>(item: T) =>
  (data: unknown): Listing<z.infer<T>> | null => {
    const parsed = listing(item).safeParse(data);
    return parsed.success ? { items: parsed.data.items, more: parsed.data.more, counts: parsed.data.counts ?? {} } : null;
  };

export const parseBillingRequests = parse(requestSchema);
export const parseBillingInvoices = parse(invoiceSchema);
export const parseBillingBusinesses = parse(businessSchema);

/** One line on what a business's billing needs, in the order staff should look at it. */
export function businessBillingNotes(b: PlatformBillingBusiness): string[] {
  const notes: string[] = [];
  if (b.cancel_stopped) notes.push("ביטול נעצר – דורש טיפול");
  if (b.open_charge === "unrecorded") notes.push("יש חיוב בבדיקה מול ספק הסליקה");
  if (b.our_stop) notes.push("החידוש נעצר אחרי שלושה ימים של תקלה אצלנו");
  if (b.payment_closed_at) notes.push("החיוב סגר את העסק לקריאה בלבד");
  if (b.failed_tries > 0) notes.push(`ניסיונות חידוש שלא עברו במחזור הנוכחי: ${b.failed_tries} מתוך 3`);
  if (b.invoices_pending > 0) notes.push(`חשבוניות שעוד לא הופקו: ${b.invoices_pending}`);
  if (b.method_expired) notes.push("תוקף הכרטיס השמור עבר");
  if (!b.has_method) notes.push("אין אמצעי תשלום שמור");
  return notes;
}
