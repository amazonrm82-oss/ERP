import "server-only";

import { moneySummary } from "@/features/money-waiting/groups";
import { countUnread } from "@/features/notifications/queries";
import { parseReportData } from "@/features/reports/schemas";
import { errorCode } from "@/lib/db-read";
import { endOfToday, zoneDate, zonedIso } from "@/lib/format";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { overviewParts, type OrgSummary } from "./model";

/**
 * CHN-06: one business's part of the overview, read with the person's own session exactly as the business's own screens
 * read it (RLS decides): unread notices (the bell's count), the person's own open tasks due today or overdue (My day's
 * rule; not for a viewer) and money waiting (public.report_money_waiting as the money screen opens for that role: a
 * member's own records, anyone else's whole view). Each part is read
 * on its own; a part that fails is null and the others still show. Nothing here reads more than one business.
 */
export async function getOrgSummary(orgId: string, name: string, role: string, userId: string): Promise<OrgSummary> {
  // owner (951) ב: only what the person's role there reads (overviewParts); the RLS of the business decides every count
  const parts = overviewParts(role);
  const supabase = await createClient();
  const org = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  const zone = !org.error && typeof org.data?.timezone === "string" ? org.data.timezone : undefined;
  const now = new Date();

  const unread = countUnread(orgId, userId).catch(async () => {
    await serverLog("warn", "overview.part_failed", { org_id: orgId, code: "unread" });
    return null;
  });

  const tasks = (async () => {
    if (!parts.tasks) return null;
    const base = () =>
      supabase
        .from("tasks")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", orgId)
        .eq("owner_id", userId)
        .eq("status", "open")
        .is("deleted_at", null);
    const [due, overdue] = await Promise.all([
      base().lte("due_at", endOfToday(now, zone)),
      base().lt("due_at", zonedIso(zoneDate(now, zone), "00:00:00", zone)),
    ]);
    if (due.error || overdue.error) {
      await serverLog("warn", "overview.part_failed", { org_id: orgId, code: errorCode(due.error ?? overdue.error) });
      return null;
    }
    return { due: due.count ?? 0, overdue: overdue.count ?? 0 };
  })();

  const money = (async () => {
    const result = await supabase.rpc("report_money_waiting", { p_org: orgId, p_owner: parts.moneyOwner === "me" ? userId : null });
    if (result.error || result.data === null) {
      if (result.error) await serverLog("warn", "overview.part_failed", { org_id: orgId, code: errorCode(result.error) });
      return null;
    }
    try {
      const summary = moneySummary(parseReportData("report_money_waiting", result.data));
      return { total: summary.total, parts: summary.parts };
    } catch {
      return null;
    }
  })();

  const [u, t, m] = await Promise.all([unread, tasks, money]);
  return { orgId, name, role, unread: u, tasks: t, money: m };
}
