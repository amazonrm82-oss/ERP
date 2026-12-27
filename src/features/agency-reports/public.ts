import { z } from "zod";

import { publicAdReportFrom, type PublicAdReport } from "@/features/ad-report-links/public";

// CHN-02: the monthly report to a client, from public.agency_report_public(token, ip_hash) (service_role only) and, for the
// app's preview, public.agency_report_preview(org, report). The answer is ad_report_public's shape (ADS-06's snapshot: numbers
// and cleaned labels only) plus the month and the day it was approved. No ids, no lead, no person.

/** The link: 64 base64url characters (only its SHA-256 is kept). */
export const AGENCY_REPORT_TOKEN = /^[A-Za-z0-9_-]{64}$/;
export const publicAgencyReportPath = (token: string) => `/f/agency/${token}`;
export const agencyReportsPath = (orgId: string) => `/o/${orgId}/reports/agency`;
export const agencyReportPath = (orgId: string, id: string) => `/o/${orgId}/reports/agency/${id}`;

/** ADS-06's lifetimes (owner (799) ג), the same for an approved monthly report; default 90 days */
export const AGENCY_REPORT_DAYS = [30, 90, 365] as const;
export type AgencyReportDays = (typeof AGENCY_REPORT_DAYS)[number];
export const AGENCY_REPORT_DEFAULT_DAYS: AgencyReportDays = 90;
/** at most 20 live reports (drafts and approved reports whose link opens), app.agency_report_max() */
export const AGENCY_REPORT_MAX = 20;
/** months a report may be made for: the running month and the 36 before it (app.agency_report_month_ok) */
export const AGENCY_REPORT_MONTHS_BACK = 36;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export type PublicAgencyReport = PublicAdReport & {
  month: string;
  approvedOn: string | null;
  /** revenue / cost of the totals (return on ad spend), two decimals; null without costs or with a cost of 0 */
  roas: number | null;
};

/** Return on ad spend: won money divided by the ad cost, two decimals; null without a cost. */
export function roasOf(revenue: number, cost: number | null | undefined): number | null {
  if (cost === null || cost === undefined || cost <= 0) return null;
  return Math.round((revenue / cost) * 100) / 100;
}

const extras = z.object({ month: day, approved_on: day.nullable() });

/**
 * The answer as the page needs it, or null when it does not have the expected shape: the month and approval day are taken
 * off, the rest must be exactly ADS-06's shape (publicAdReportFrom refuses an extra key). The preview's `status` key is
 * allowed only when `preview` is set. An answer without an expiry (a draft's preview) reads the expiry as the period's end.
 */
export function publicAgencyReportFrom(raw: unknown, preview = false): (PublicAgencyReport & { status?: string }) | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { month, approved_on, status, expires_on, ...rest } = raw as Record<string, unknown>;
  const head = extras.safeParse({ month, approved_on });
  if (!head.success) return null;
  if (status !== undefined && (!preview || !["draft", "approved"].includes(String(status)))) return null;
  if (expires_on !== null && !day.safeParse(expires_on).success) return null;
  const period = (rest.period ?? {}) as { to?: unknown };
  const base = publicAdReportFrom({ ...rest, expires_on: expires_on ?? period.to });
  if (!base) return null;
  return {
    ...base,
    month: head.data.month,
    approvedOn: head.data.approved_on,
    roas: base.costsShown && base.totals.costs ? roasOf(base.totals.revenue, base.totals.costs.cost) : null,
    ...(preview && typeof status === "string" ? { status } : {}),
  };
}

const HEBREW_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

/** "נובמבר 2026" for "2026-11-01" */
export function monthText(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${HEBREW_MONTHS[(m ?? 1) - 1] ?? ""} ${y}`;
}

/** The months a report may be made for, newest first: "YYYY-MM-01" from the business's today. */
export function agencyReportMonths(today: string, back = AGENCY_REPORT_MONTHS_BACK): string[] {
  const [y, m] = today.split("-").map(Number);
  const out: string[] = [];
  for (let i = 0; i <= back; i += 1) {
    const total = y * 12 + (m - 1) - i;
    const yy = Math.floor(total / 12);
    const mm = (total % 12) + 1;
    out.push(`${yy}-${String(mm).padStart(2, "0")}-01`);
  }
  return out;
}

export type AgencyReportStatus = "draft" | "approved";
export type AgencyReportReason = "revoked" | "expired" | "pages_closed" | "feature_off";

/** A row of public.agency_reports_list */
const listSchema = z.array(
  z.object({
    id: z.string().uuid(),
    month: day,
    period_from: day,
    period_to: day,
    status: z.enum(["draft", "approved"]),
    costs: z.boolean(),
    created_at: z.string(),
    approved_at: z.string().nullable(),
    expires_at: z.string().nullable(),
    revoked: z.boolean(),
    usable: z.boolean(),
    reason: z.enum(["revoked", "expired", "pages_closed", "feature_off"]).nullable(),
  }),
);
export type AgencyReportRow = {
  id: string;
  month: string;
  periodFrom: string;
  periodTo: string;
  status: AgencyReportStatus;
  costs: boolean;
  createdAt: string;
  approvedAt: string | null;
  expiresAt: string | null;
  revoked: boolean;
  usable: boolean;
  reason: AgencyReportReason | null;
};

export function agencyReportsFrom(raw: unknown): AgencyReportRow[] | null {
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.map((r) => ({
    id: r.id,
    month: r.month,
    periodFrom: r.period_from,
    periodTo: r.period_to,
    status: r.status,
    costs: r.costs,
    createdAt: r.created_at,
    approvedAt: r.approved_at,
    expiresAt: r.expires_at,
    revoked: r.revoked,
    usable: r.usable,
    reason: r.reason,
  }));
}

export const AGENCY_REPORT_REASONS: Record<AgencyReportReason, string> = {
  revoked: "הקישור בוטל",
  expired: "פג תוקף",
  pages_closed: "הדפים הציבוריים של העסק סגורים",
  feature_off: "לא בחבילה הנוכחית",
};

/** The state of a row in Hebrew */
export function agencyReportStateText(row: Pick<AgencyReportRow, "status" | "usable" | "reason">): string {
  if (row.status === "draft") return "טיוטה, מחכה לאישור";
  if (row.usable) return "אושר, הקישור פעיל";
  return row.reason ? `אושר · ${AGENCY_REPORT_REASONS[row.reason]}` : "אושר";
}
