// GOL-05: the forecast categories a rep sets on a deal (deals.forecast_category, constraint deals_forecast_category_check in
// migration forecast_categories; unit test forecast-categories reads it), and the leaderboard's answer.

import { z } from "zod";

import { paths } from "@/lib/paths";

export const FORECAST_CATEGORIES = ["commit", "likely", "possible"] as const;
export type ForecastCategory = (typeof FORECAST_CATEGORIES)[number];

export const FORECAST_CATEGORY_LABELS: Record<ForecastCategory, string> = { commit: "בטוח", likely: "סביר", possible: "אפשרי" };

export function isForecastCategory(value: unknown): value is ForecastCategory {
  return typeof value === "string" && (FORECAST_CATEGORIES as readonly string[]).includes(value);
}

export const LEADERBOARD_PERIODS = ["month", "quarter", "year"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];
export const LEADERBOARD_PERIOD_LABELS: Record<LeaderboardPeriod, string> = { month: "החודש", quarter: "הרבעון", year: "השנה" };

export function leaderboardPeriod(value: unknown): LeaderboardPeriod {
  return typeof value === "string" && (LEADERBOARD_PERIODS as readonly string[]).includes(value) ? (value as LeaderboardPeriod) : "month";
}

export const leaderboardPath = (orgId: string) => `${paths.reports(orgId)}/leaderboard`;

const amount = z.number().int();
const count = z.number().int().nonnegative();

/** public.forecast_leaderboard's answer. */
export const leaderboardSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    period: z.enum(LEADERBOARD_PERIODS),
    period_start: z.string(),
    period_end: z.string(),
    partial: z.boolean(),
    rows: z.array(
      z.object({
        owner_id: z.string().nullable(),
        name: z.string().nullable(),
        won_deals: count,
        won_amount: amount,
        commit_amount: amount,
        likely_amount: amount,
        possible_amount: amount,
        open_deals: count,
      }),
    ),
  }),
]);
export type Leaderboard = z.infer<typeof leaderboardSchema>;
export type LeaderboardRow = Extract<Leaderboard, { allowed: true }>["rows"][number];

/** The totals row of the board. */
export function leaderboardTotals(rows: LeaderboardRow[]) {
  return rows.reduce(
    (sum, row) => ({
      won_deals: sum.won_deals + row.won_deals,
      won_amount: sum.won_amount + row.won_amount,
      commit_amount: sum.commit_amount + row.commit_amount,
      likely_amount: sum.likely_amount + row.likely_amount,
      possible_amount: sum.possible_amount + row.possible_amount,
    }),
    { won_deals: 0, won_amount: 0, commit_amount: 0, likely_amount: 0, possible_amount: 0 },
  );
}
