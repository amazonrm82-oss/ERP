import { z } from "zod";

import { parseReportData, type ReportData } from "@/features/reports/schemas";

// CNS-11: the consents and unsubscribes report (public.report_consents, security invoker, owners and admins) and the
// platform's alert (public.platform_consent_alerts) as the screens read them. Pure, so the unit test uses it.

/** The longest period the report takes (the function refuses more, hint report:days). */
export const CONSENT_REPORT_MAX_DAYS = 366;
/** The periods offered on the screen, in days. */
export const CONSENT_REPORT_PERIODS = [30, 90, 365] as const;
export type ConsentReportPeriod = (typeof CONSENT_REPORT_PERIODS)[number];

/** Customer-made blocklist entries: they are what "unsubscribes" counts (keep in step with the migration). */
export const UNSUBSCRIBE_REASONS = ["unsubscribe_link", "sms_reply", "whatsapp_reply"] as const;

const count = z.coerce.number().int().nonnegative();
const rate = z.coerce.number().nullable();

export type ConsentReport = Extract<ReportData<"report_consents">, { allowed: true }>;

/** The function's answer: the report, or null when the caller may not see it ({allowed:false}). Throws on a bad shape (FXC-12). */
export function parseConsentReport(raw: unknown): ConsentReport | null {
  const data = parseReportData("report_consents", raw);
  return data.allowed ? data : null;
}

const alertsSchema = z.object({
  days: count,
  thresholds: z.object({ min_sent: count, unsubscribe_rate: z.coerce.number(), complaint_rate: z.coerce.number(), min_complaints: count }),
  businesses: z.array(
    z.object({
      organization_id: z.string(),
      name: z.string(),
      sent: count,
      unsubscribes: count,
      complaints: count,
      unsubscribe_rate: rate,
      complaint_rate: rate,
      held: z.boolean(),
    }),
  ),
});
export type ConsentAlerts = z.infer<typeof alertsSchema>;

export function parseConsentAlerts(raw: unknown): ConsentAlerts {
  return alertsSchema.parse(raw);
}

/** The period's first and last day for a number of days ending today (in the business's zone). */
export function reportRange(today: string, days: number): { from: string; to: string } {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - (days - 1));
  return { from: date.toISOString().slice(0, 10), to: today };
}

export function isReportPeriod(value: unknown): value is ConsentReportPeriod {
  return typeof value === "number" && (CONSENT_REPORT_PERIODS as readonly number[]).includes(value);
}

/** A rate as the screen shows it ("2.5%"; "—" when nothing went out). */
export function rateText(value: number | null): string {
  return value === null ? "—" : `${Number(value).toLocaleString("he-IL", { maximumFractionDigits: 2 })}%`;
}

export const HOLD_BANNER_TEXT =
  "צוות מקסוז השעה את השליחה האוטומטית של העסק ללקוחות, בגלל שיעור חריג של הסרות או תלונות. הודעות לצוות ממשיכות כרגיל. לפרטים פנו לתמיכה.";
