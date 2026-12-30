// ADM-07: cost per business against what it paid (migration 021434). The database counts usage and prices it; this file
// parses its answer, words it in Hebrew and reads the platform owner's price input. Counts and agorot only.

import { formatMoney, formatNumber } from "@/lib/format";

export const UNIT_KEYS = ["sms_segment", "whatsapp_message", "ai_credit", "storage_gb_month"] as const;
export type UnitKey = (typeof UNIT_KEYS)[number];

export const UNIT_LABELS: Record<UnitKey, { title: string; unit: string }> = {
  sms_segment: { title: "SMS", unit: "לכל מקטע" },
  whatsapp_message: { title: "WhatsApp", unit: "לכל הודעה" },
  ai_credit: { title: "AI", unit: "לכל קרדיט" },
  storage_gb_month: { title: "אחסון", unit: "לכל GB לחודש" },
};

export type UnitPrice = { key: UnitKey; priceAgorot: number | null; updatedAt: string | null };

export const isUnitKey = (v: unknown): v is UnitKey => typeof v === "string" && (UNIT_KEYS as readonly string[]).includes(v);
const numOrNull = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export function parseUnitPrices(value: unknown): UnitPrice[] {
  const rows = Array.isArray(value) ? value : [];
  return UNIT_KEYS.map((key) => {
    const row = rows.find((r) => r && typeof r === "object" && (r as Record<string, unknown>).key === key) as Record<string, unknown> | undefined;
    return { key, priceAgorot: numOrNull(row?.price_agorot), updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null };
  });
}

/**
 * The owner's typed price in shekels ("0.055", "1,5" or empty) to agorot with up to 4 decimals, as the database keeps it.
 * Empty = clear the price (null). Anything else that is not a number from 0 to 1,000,000 ₪ with up to 6 decimals is refused.
 */
export function parseShekelPrice(text: string): { ok: true; agorot: number | null } | { ok: false } {
  const t = text.trim().replace(/[₪\s]/g, "").replace(",", ".");
  if (t === "") return { ok: true, agorot: null };
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(t)) return { ok: false };
  const [whole, frac = ""] = t.split(".");
  // shekels to agorot without floating point: move the decimal point two places
  const padded = (frac + "000000").slice(0, 6);
  const agorotText = `${Number(whole) * 100 + Number(padded.slice(0, 2))}.${padded.slice(2)}`;
  const agorot = Number(agorotText);
  if (!Number.isFinite(agorot) || agorot > 100_000_000) return { ok: false };
  return { ok: true, agorot };
}

/** A price in agorot (up to 4 decimals) as shekels for the form: 5.5 -> "0.055". */
export function agorotToShekelText(agorot: number | null): string {
  if (agorot === null) return "";
  return String(Number((agorot / 100).toFixed(6)));
}

export type CostLine = { quantity: number | null; costAgorot: number | null };
export type OrgCostRow = {
  id: string;
  name: string;
  status: string;
  deleted: boolean;
  planKey: string | null;
  sms: CostLine;
  whatsapp: CostLine;
  ai: CostLine;
  storage: CostLine;
  costAgorot: number;
  missingPrices: UnitKey[];
  paidNetAgorot: number;
  paidTotalAgorot: number;
  invoices: number;
  pendingNetAgorot: number;
  pendingInvoices: number;
  marginAgorot: number;
};
export type CostMonth = { month: string; rows: OrgCostRow[] };
export type OrgCosts = { month: string; total: number; offset: number; nextOffset: number | null; months: CostMonth[]; rows: OrgCostRow[] };

const line = (v: unknown): CostLine => {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return { quantity: numOrNull(o.quantity), costAgorot: numOrNull(o.cost_agorot) };
};

function parseRows(value: unknown): OrgCostRow[] {
  return (Array.isArray(value) ? value : []).flatMap((r): OrgCostRow[] => {
    if (!r || typeof r !== "object") return [];
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string") return [];
    return [
      {
        id: o.id,
        name: typeof o.name === "string" ? o.name : "",
        status: typeof o.status === "string" ? o.status : "",
        deleted: o.deleted === true,
        planKey: typeof o.plan_key === "string" ? o.plan_key : null,
        sms: line(o.sms),
        whatsapp: line(o.whatsapp),
        ai: line(o.ai),
        storage: line(o.storage),
        costAgorot: numOrNull(o.cost_agorot) ?? 0,
        missingPrices: Array.isArray(o.missing_prices) ? o.missing_prices.filter(isUnitKey) : [],
        paidNetAgorot: numOrNull(o.paid_net_agorot) ?? 0,
        paidTotalAgorot: numOrNull(o.paid_total_agorot) ?? 0,
        invoices: numOrNull(o.invoices) ?? 0,
        pendingNetAgorot: numOrNull(o.pending_net_agorot) ?? 0,
        pendingInvoices: numOrNull(o.pending_invoices) ?? 0,
        marginAgorot: numOrNull(o.margin_agorot) ?? 0,
      },
    ];
  });
}

export function parseOrgCosts(value: unknown): OrgCosts | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.month !== "string") return null;
  const months = (Array.isArray(v.months) ? v.months : []).flatMap((m): CostMonth[] => {
    if (!m || typeof m !== "object" || typeof (m as Record<string, unknown>).month !== "string") return [];
    const o = m as Record<string, unknown>;
    return [{ month: String(o.month).slice(0, 10), rows: parseRows(o.rows) }];
  });
  const rows = months[0]?.rows ?? parseRows(v.rows);
  return {
    month: v.month.slice(0, 10),
    total: numOrNull(v.total) ?? rows.length,
    offset: numOrNull(v.offset) ?? 0,
    nextOffset: numOrNull(v.next_offset),
    months: months.length > 0 ? months : [{ month: v.month.slice(0, 10), rows }],
    rows,
  };
}

/** The cost cell of a row: its amount, or "חסר מחיר" when a unit it used has no price (the amount would be too low). */
export function rowCostText(row: OrgCostRow): string {
  return row.missingPrices.length > 0 ? "חסר מחיר" : formatMoney(row.costAgorot);
}

/** The usage of one unit in words: "1,200 מקטעים", "0.4 GB", or "אין נתונים" (a month without a storage snapshot). */
export function quantityText(key: UnitKey, quantity: number | null): string {
  if (quantity === null) return "אין נתונים";
  switch (key) {
    case "sms_segment":
      return `${formatNumber(quantity)} מקטעים`;
    case "whatsapp_message":
      return `${formatNumber(quantity)} הודעות`;
    case "ai_credit":
      return `${formatNumber(quantity)} קרדיטים`;
    case "storage_gb_month":
      return `${formatNumber(Math.round((quantity / 1024 ** 3) * 100) / 100)} GB`;
  }
}

/** A cost in words: an amount, "אין מחיר" when the platform owner has not set the unit's price, or a dash without usage. */
export function costText(cost: CostLine, priceSet: boolean): string {
  if (cost.quantity === null) return "—";
  if (cost.costAgorot !== null) return formatMoney(cost.costAgorot);
  return priceSet || cost.quantity === 0 ? "—" : "אין מחיר";
}

/** "YYYY-MM" of the current month in the platform's zone, and the months a page may ask for. */
export function monthParam(value: string, currentMonth: string): string {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value >= "2026-01" && value <= currentMonth ? value : currentMonth;
}

export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

const HEBREW_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${HEBREW_MONTHS[m - 1] ?? ""} ${y}`;
}
