// OPS-11 (owner (530) א): product usage, daily counts per business and capability kept in our own database only.
// PRODUCT_USAGE_KEYS mirrors app.product_usage_keys() (migration _product_usage.sql); tests/unit/product-usage.test.ts
// reads the migration and fails when the two differ.

export const PRODUCT_USAGE_KEYS = [
  "leads_created",
  "contacts_created",
  "companies_created",
  "deals_created",
  "tasks_created",
  "meetings_created",
  "notes_logged",
  "quotes_created",
  "orders_created",
  "documents_recorded",
  "payments_recorded",
  "automation_runs",
  "messages_email",
  "messages_sms",
  "messages_whatsapp",
  "ai_actions",
  "ai_automation_steps",
  "imports",
  "form_submissions",
  "signatures_sent",
  "exports",
] as const;

export type ProductUsageKey = (typeof PRODUCT_USAGE_KEYS)[number];

export const PRODUCT_USAGE_LABELS: Record<ProductUsageKey, string> = {
  leads_created: "לידים שנוצרו",
  contacts_created: "אנשי קשר שנוצרו",
  companies_created: "חברות שנוצרו",
  deals_created: "עסקאות שנוצרו",
  tasks_created: "משימות שנוצרו",
  meetings_created: "פגישות שנקבעו",
  notes_logged: "פעילויות שתועדו",
  quotes_created: "הצעות מחיר",
  orders_created: "הזמנות",
  documents_recorded: "מסמכים חשבונאיים",
  payments_recorded: "תשלומים שנרשמו",
  automation_runs: "הרצות אוטומציה",
  messages_email: "אימיילים ששלחו ללקוחות",
  messages_sms: "הודעות SMS ללקוחות",
  messages_whatsapp: "הודעות WhatsApp ללקוחות",
  ai_actions: "פעולות AI של אנשים",
  ai_automation_steps: "צעדי AI באוטומציות",
  imports: "ייבואים",
  form_submissions: "פניות מטפסים",
  signatures_sent: "מסמכים שנשלחו לחתימה",
  exports: "ייצואים",
};

export const PRODUCT_USAGE_GRAINS = ["day", "week", "month"] as const;
export type ProductUsageGrain = (typeof PRODUCT_USAGE_GRAINS)[number];
export const PRODUCT_USAGE_GRAIN_LABELS: Record<ProductUsageGrain, string> = { day: "יום", week: "שבוע", month: "חודש" };

/** The ranges the screen offers, in days back from yesterday (the job counts up to yesterday). */
export const PRODUCT_USAGE_RANGES = [7, 30, 90, 365] as const;
export const PRODUCT_USAGE_PAGE_SIZE = 50;

/**
 * The ranges the job keeps a per-business snapshot of (ending yesterday; app.product_usage_org_ranges). Any other range
 * reads the kept platform-wide sums only (no per-business list).
 */
export const PRODUCT_USAGE_BY_BUSINESS_RANGES = [7, 30, 90] as const;

/** The first day the database answers for (platform_product_usage refuses an earlier one). */
export const PRODUCT_USAGE_FIRST_DAY = "2026-01-01";

/** count = uses; peak = the most businesses on one day; businesses = distinct businesses (null when not read). */
export type UsageCount = { count: number; peak: number; businesses: number | null };
export type ProductUsage = {
  from: string;
  to: string;
  grain: ProductUsageGrain;
  org: string | null;
  countedThrough: string | null;
  waiting: number;
  /** the earliest day any count exists for */
  firstDay: string | null;
  /** the per-business part (distinct businesses and the business page) was read */
  byBusiness: boolean;
  /** the snapshot holds every business's counts of yesterday (else the business list is partial or old) */
  snapshotComplete: boolean;
  periods: string[];
  /** period -> key -> count */
  series: Record<string, Partial<Record<ProductUsageKey, UsageCount>>>;
  totals: Partial<Record<ProductUsageKey, UsageCount>>;
  businesses: { id: string; total: number; counts: Partial<Record<ProductUsageKey, number>> }[];
  businessTotal: number;
  nextOffset: number | null;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const isKey = (v: unknown): v is ProductUsageKey => typeof v === "string" && (PRODUCT_USAGE_KEYS as readonly string[]).includes(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Reads platform_product_usage's answer; unknown keys and malformed rows are left out. */
export function parseProductUsage(value: unknown): ProductUsage | null {
  if (!isObj(value) || !isDay(value.from) || !isDay(value.to)) return null;
  const grain = (PRODUCT_USAGE_GRAINS as readonly string[]).includes(value.grain as string) ? (value.grain as ProductUsageGrain) : "day";
  const series: ProductUsage["series"] = {};
  for (const row of Array.isArray(value.series) ? value.series : []) {
    if (!isObj(row) || !isDay(row.period) || !isKey(row.key)) continue;
    (series[row.period] ??= {})[row.key] = { count: num(row.count), peak: num(row.peak_businesses), businesses: null };
  }
  const totals: ProductUsage["totals"] = {};
  if (isObj(value.totals)) {
    for (const [k, t] of Object.entries(value.totals)) {
      if (isKey(k) && isObj(t)) {
        totals[k] = { count: num(t.count), peak: num(t.peak_businesses), businesses: typeof t.businesses === "number" ? num(t.businesses) : null };
      }
    }
  }
  const businesses = (Array.isArray(value.businesses) ? value.businesses : []).flatMap((b) => {
    if (!isObj(b) || typeof b.id !== "string") return [];
    const counts: Partial<Record<ProductUsageKey, number>> = {};
    if (isObj(b.counts)) for (const [k, n] of Object.entries(b.counts)) if (isKey(k)) counts[k] = num(n);
    return [{ id: b.id, total: num(b.total), counts }];
  });
  return {
    from: value.from,
    to: value.to,
    grain,
    org: typeof value.org === "string" ? value.org : null,
    countedThrough: isDay(value.counted_through) ? value.counted_through : null,
    waiting: num(value.waiting),
    firstDay: isDay(value.first_day) ? value.first_day : null,
    byBusiness: value.by_business === true,
    snapshotComplete: value.snapshot_complete === true,
    periods: Object.keys(series).sort(),
    series,
    totals,
    businesses,
    businessTotal: num(value.business_total),
    nextOffset: typeof value.next_offset === "number" ? value.next_offset : null,
  };
}

/** Keys with any count first (most businesses, else the daily peak, then most uses), then the unused ones in list order. */
export function keysByUse(totals: ProductUsage["totals"]): ProductUsageKey[] {
  return [...PRODUCT_USAGE_KEYS].sort((a, b) => {
    const ta = totals[a];
    const tb = totals[b];
    const ba = ta?.businesses ?? ta?.peak ?? 0;
    const bb = tb?.businesses ?? tb?.peak ?? 0;
    return bb - ba || (tb?.count ?? 0) - (ta?.count ?? 0) || PRODUCT_USAGE_KEYS.indexOf(a) - PRODUCT_USAGE_KEYS.indexOf(b);
  });
}

/** The day `days` days before `day` (YYYY-MM-DD, calendar arithmetic in UTC). */
export function daysBefore(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
