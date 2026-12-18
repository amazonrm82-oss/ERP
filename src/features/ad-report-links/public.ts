import { z } from "zod";

// ADS-06 (owner (790) א: "דף בקישור סודי, מספרים בלבד"): the shared lead quality report, from public.ad_report_public(token,
// ip_hash) (service_role only). The answer is a stored snapshot: the business's display name, logo and colour, the period and
// the numbers per campaign, per campaign and ad, and per platform (leads, relevant leads, won deals, won money in agorot).
// No ids, no lead, no person.

/** The link: 64 base64url characters (only its SHA-256 is kept). */
export const AD_REPORT_LINK_TOKEN = /^[A-Za-z0-9_-]{64}$/;

export const publicAdReportPath = (token: string) => `/f/ads/${token}`;

export const AD_REPORT_PLATFORMS = ["meta", "google", "other"] as const;
export type AdReportPlatform = (typeof AD_REPORT_PLATFORMS)[number];

const count = z.number().int().min(0);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const label = z.string().max(200).nullable();
const numbers = { leads: count, relevant: count, deals: count, revenue: count };

const schema = z
  .object({
    business: z.object({ display_name: z.string() }).strict(),
    brand: z.object({ logo: z.string().nullable(), color: z.string().nullable() }).strict(),
    built_with: z.boolean(),
    currency: z.literal("ILS"),
    period: z.object({ from: day, to: day }).strict(),
    taken_on: day,
    expires_on: day,
    totals: z.object(numbers).strict(),
    campaigns: z.array(z.object({ campaign: label, ...numbers }).strict()),
    ads: z.array(z.object({ campaign: label, ad: label, ...numbers }).strict()),
    platforms: z.array(z.object({ platform: z.enum(AD_REPORT_PLATFORMS), ...numbers }).strict()),
  })
  .strict();

export type AdReportNumbers = { leads: number; relevant: number; deals: number; revenue: number };
export type AdReportRow = AdReportNumbers & {
  /** a key for the page only (the answer holds no ids) */
  key: string;
  label: string;
  /** relevant / leads, one decimal; null without leads */
  relevantRate: number | null;
};

export type PublicAdReport = {
  business: string;
  logoPath: string | null;
  color: string | null;
  builtWith: boolean;
  periodFrom: string;
  periodTo: string;
  takenOn: string;
  expiresOn: string;
  totals: AdReportNumbers & { relevantRate: number | null };
  campaigns: AdReportRow[];
  ads: AdReportRow[];
  platforms: AdReportRow[];
};

export const NO_CAMPAIGN = "ללא קמפיין";
export const NO_AD = "ללא מודעה";
export const PLATFORM_NAMES: Record<AdReportPlatform, string> = { meta: "Meta", google: "Google", other: "אחר" };

/** relevant / leads as a percent with one decimal, or null without leads */
export function relevantRate(relevant: number, leads: number): number | null {
  return leads > 0 ? Math.round((relevant / leads) * 1000) / 10 : null;
}

const numbersOf = (r: AdReportNumbers): AdReportNumbers => ({ leads: r.leads, relevant: r.relevant, deals: r.deals, revenue: r.revenue });

/** The answer as the page needs it, or null when it does not have the expected shape (an extra key is refused too). */
export function publicAdReportFrom(raw: unknown): PublicAdReport | null {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  return {
    business: d.business.display_name,
    logoPath: d.brand.logo,
    color: d.brand.color,
    builtWith: d.built_with,
    periodFrom: d.period.from,
    periodTo: d.period.to,
    takenOn: d.taken_on,
    expiresOn: d.expires_on,
    totals: { ...numbersOf(d.totals), relevantRate: relevantRate(d.totals.relevant, d.totals.leads) },
    campaigns: d.campaigns.map((r, i) => ({
      ...numbersOf(r),
      key: `c${i}`,
      label: r.campaign ?? NO_CAMPAIGN,
      relevantRate: relevantRate(r.relevant, r.leads),
    })),
    ads: d.ads.map((r, i) => ({
      ...numbersOf(r),
      key: `a${i}`,
      label: `${r.campaign ?? NO_CAMPAIGN} · ${r.ad ?? NO_AD}`,
      relevantRate: relevantRate(r.relevant, r.leads),
    })),
    platforms: d.platforms.map((r, i) => ({
      ...numbersOf(r),
      key: `p${i}`,
      label: PLATFORM_NAMES[r.platform],
      relevantRate: relevantRate(r.relevant, r.leads),
    })),
  };
}

/** A staff list row of public.ad_report_links_list */
const listSchema = z.array(
  z.object({
    id: z.string().uuid(),
    period_from: day,
    period_to: day,
    created_at: z.string(),
    expires_at: z.string(),
    usable: z.boolean(),
    reason: z.enum(["expired", "pages_closed", "feature_off"]).nullable(),
  }),
);
export type AdReportLink = {
  id: string;
  periodFrom: string;
  periodTo: string;
  createdAt: string;
  expiresAt: string;
  usable: boolean;
  reason: "expired" | "pages_closed" | "feature_off" | null;
};

export function adReportLinksFrom(raw: unknown): AdReportLink[] | null {
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data.map((l) => ({
    id: l.id,
    periodFrom: l.period_from,
    periodTo: l.period_to,
    createdAt: l.created_at,
    expiresAt: l.expires_at,
    usable: l.usable,
    reason: l.reason,
  }));
}

export const AD_REPORT_LINK_REASONS: Record<NonNullable<AdReportLink["reason"]>, string> = {
  expired: "פג תוקף",
  pages_closed: "הדפים הציבוריים של העסק סגורים",
  feature_off: "לא בחבילה הנוכחית",
};
