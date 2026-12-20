import { z } from "zod";

// ADS-06 (owner (790) א: "דף בקישור סודי, מספרים בלבד"): the shared lead quality report, from public.ad_report_public(token,
// ip_hash) (service_role only). The answer is a stored snapshot: the business's display name, logo and colour, the period and
// the numbers per campaign, per campaign and ad, and per platform (leads, relevant leads, won deals, won money in agorot).
// No ids, no lead, no person.

/** The link: 64 base64url characters (only its SHA-256 is kept). */
export const AD_REPORT_LINK_TOKEN = /^[A-Za-z0-9_-]{64}$/;

/** Owner (799) ג: how long a link lives, chosen when it is made (default 90 days) */
export const AD_REPORT_LINK_DAYS = [30, 90, 365] as const;
export type AdReportLinkDays = (typeof AD_REPORT_LINK_DAYS)[number];
export const AD_REPORT_LINK_DEFAULT_DAYS: AdReportLinkDays = 90;

export const publicAdReportPath = (token: string) => `/f/ads/${token}`;

export const AD_REPORT_PLATFORMS = ["meta", "google", "other"] as const;
export type AdReportPlatform = (typeof AD_REPORT_PLATFORMS)[number];

const count = z.number().int().min(0);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
// owner (797) א: at most 80 characters are shown; a snapshot taken before that answer may hold up to 200, cut on the page
const label = z.string().max(200).nullable();
/** Owner (797) א: a label is cut to 80 characters (code points) and only ever rendered as plain text. */
export const AD_REPORT_LABEL_MAX = 80;
export const cutLabel = (value: string) => Array.from(value).slice(0, AD_REPORT_LABEL_MAX).join("");
const numbers = { leads: count, relevant: count, deals: count, revenue: count };
const amount = count.nullable();
const costKeys = { cost: amount, cost_per_lead: amount, cost_per_deal: amount, roi: z.number().min(-1).nullable() };
// owner (805) ב (021546): a snapshot made since then also keeps the cost per relevant lead; one made under 021542 does not
const costKeysRelevant = { ...costKeys, cost_per_relevant: amount };
const withCosts = <T extends z.ZodRawShape>(shape: T) =>
  z.union([z.object({ ...shape, ...costKeysRelevant }).strict(), z.object({ ...shape, ...costKeys }).strict(), z.object(shape).strict()]);

const schema = z
  .object({
    business: z.object({ display_name: z.string() }).strict(),
    brand: z.object({ logo: z.string().nullable(), color: z.string().nullable() }).strict(),
    built_with: z.boolean(),
    currency: z.literal("ILS"),
    period: z.object({ from: day, to: day }).strict(),
    taken_on: day,
    expires_on: day,
    // answered only when the snapshot holds costs (021542); missing = no costs, 021541's shape
    costs_shown: z.literal(true).optional(),
    totals: withCosts(numbers),
    campaigns: z.array(withCosts({ campaign: label, ...numbers })),
    ads: z.array(z.object({ campaign: label, ad: label, ...numbers }).strict()),
    // owner (804) ב (021546): the platforms carry the cost keys too in a snapshot with costs made since then
    platforms: z.array(withCosts({ platform: z.enum(AD_REPORT_PLATFORMS), ...numbers })),
  })
  .strict()
  // the cost keys are there on every row or on none, as costs_shown says (021542's snapshots keep no platform cost)
  .refine((d) => [d.totals, ...d.campaigns].every((r) => ("cost" in r) === (d.costs_shown === true)))
  .refine((d) => {
    const costed = d.platforms.filter((r) => "cost" in r).length;
    return costed === 0 || (costed === d.platforms.length && d.costs_shown === true);
  })
  // the cost per relevant lead on every row that has costs, or on none
  .refine((d) => {
    const costed = [d.totals, ...d.campaigns, ...d.platforms].filter((r) => "cost" in r);
    return costed.every((r) => ("cost_per_relevant" in r) === ("cost_per_relevant" in d.totals));
  });

export type AdReportCosts = {
  cost: number | null;
  costPerLead: number | null;
  /** owner (805) ב: undefined in a snapshot made before 021546 (it did not keep it) */
  costPerRelevant?: number | null;
  costPerDeal: number | null;
  roiPercent: number | null;
};
export type AdReportNumbers = { leads: number; relevant: number; deals: number; revenue: number };
export type AdReportRow = AdReportNumbers & {
  /** a key for the page only (the answer holds no ids) */
  key: string;
  label: string;
  /** relevant / leads, one decimal; null without leads */
  relevantRate: number | null;
  /** owner (798) ב: on the totals and campaigns, and (804) ב on the platforms, only when the snapshot holds costs; never per ad */
  costs?: AdReportCosts;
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
  costsShown: boolean;
  /** owner (805) ב: the snapshot keeps the cost per relevant lead (made since 021546) */
  relevantCostShown: boolean;
  /** owner (804) ב: the snapshot keeps the platforms' costs (made since 021546) */
  platformCostsShown: boolean;
  totals: AdReportNumbers & { relevantRate: number | null; costs?: AdReportCosts };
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

/** the ROI the database stores as a ratio (0.25), shown as a percent with one decimal (25%) */
const roiPercent = (roi: number | null) => (roi === null ? null : Math.round(roi * 1000) / 10);

type RawCosts = { cost: number | null; cost_per_lead: number | null; cost_per_relevant?: number | null; cost_per_deal: number | null; roi: number | null };
const costsOf = (r: object): { costs?: AdReportCosts } => {
  if (!("cost" in r)) return {};
  const c = r as RawCosts;
  return {
    costs: {
      cost: c.cost,
      costPerLead: c.cost_per_lead,
      ...("cost_per_relevant" in c ? { costPerRelevant: c.cost_per_relevant ?? null } : {}),
      costPerDeal: c.cost_per_deal,
      roiPercent: roiPercent(c.roi),
    },
  };
};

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
    costsShown: d.costs_shown === true,
    relevantCostShown: d.costs_shown === true && "cost_per_relevant" in d.totals,
    platformCostsShown: d.costs_shown === true && d.platforms.some((r) => "cost" in r),
    totals: { ...numbersOf(d.totals), relevantRate: relevantRate(d.totals.relevant, d.totals.leads), ...costsOf(d.totals) },
    campaigns: d.campaigns.map((r, i) => ({
      ...numbersOf(r),
      key: `c${i}`,
      label: r.campaign === null ? NO_CAMPAIGN : cutLabel(r.campaign),
      relevantRate: relevantRate(r.relevant, r.leads),
      ...costsOf(r),
    })),
    ads: d.ads.map((r, i) => ({
      ...numbersOf(r),
      key: `a${i}`,
      label: `${r.campaign === null ? NO_CAMPAIGN : cutLabel(r.campaign)} · ${r.ad === null ? NO_AD : cutLabel(r.ad)}`,
      relevantRate: relevantRate(r.relevant, r.leads),
    })),
    platforms: d.platforms.map((r, i) => ({
      ...numbersOf(r),
      key: `p${i}`,
      label: PLATFORM_NAMES[r.platform],
      relevantRate: relevantRate(r.relevant, r.leads),
      ...costsOf(r),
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
