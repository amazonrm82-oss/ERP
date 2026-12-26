import "server-only";

import { errorCode } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { leaderboardSchema, type Leaderboard, type LeaderboardPeriod } from "./categories";

/** GOL-05: the leaderboard of the current period, counted under the caller's own read rights (the function is invoker). */
export async function getLeaderboard(orgId: string, period: LeaderboardPeriod): Promise<Leaderboard> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("forecast_leaderboard", { p_org: orgId, p_period: period });
  if (error) throw new Error(`forecast_leaderboard failed: ${errorCode(error)}`);
  return leaderboardSchema.parse(data);
}
