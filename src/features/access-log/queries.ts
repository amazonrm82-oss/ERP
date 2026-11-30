import "server-only";

import { getUserNames } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { parseAccessItem, type AccessItem, type AccessKind, type AccessRecordType } from "./labels";

export const ACCESS_LOG_PAGE = 50;

export type AccessLogFilters = {
  from: string;
  to: string;
  userId: string | null;
  type: AccessRecordType | null;
  kind: AccessKind | null;
  page: number;
};

export type AccessLog = { allowed: boolean; items: AccessItem[]; more: boolean };

/**
 * PRK-03: one page of the personal data access log, read with the user's session through the invoker function
 * public.personal_data_access_log (owners and admins only: its sources are theirs by RLS).
 */
export async function listAccessLog(orgId: string, filters: AccessLogFilters): Promise<AccessLog> {
  const supabase = await createClient();
  const data = must(
    await supabase.rpc("personal_data_access_log", {
      p_org: orgId,
      p_from: filters.from,
      p_to: filters.to,
      p_user: filters.userId,
      p_type: filters.type,
      p_kind: filters.kind,
      p_offset: (filters.page - 1) * ACCESS_LOG_PAGE,
      p_limit: ACCESS_LOG_PAGE,
    }),
    "personal_data_access_log",
  );
  const answer = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  if (answer.allowed !== true) return { allowed: false, items: [], more: false };
  const items = Array.isArray(answer.items) ? answer.items.map(parseAccessItem).filter((item): item is AccessItem => item !== null) : [];
  return { allowed: true, items, more: answer.more === true };
}

/**
 * The names the page shows: people by user id, and the records of the four types that still exist and that the user
 * reads (a record that is gone, or erased, has no name: the page says so).
 */
export async function accessLogNames(orgId: string, items: AccessItem[]): Promise<{ people: Map<string, string>; records: Map<string, string> }> {
  const supabase = await createClient();
  const ids = (type: string) => [...new Set(items.filter((i) => i.entityType === type && i.entityId).map((i) => i.entityId as string))];
  const [people, leads, contacts, companies, deals] = await Promise.all([
    getUserNames(items.map((i) => i.userId)),
    ids("lead").length ? supabase.from("leads").select("id, full_name, email, phone").eq("organization_id", orgId).in("id", ids("lead")) : null,
    ids("contact").length ? supabase.from("contacts").select("id, full_name, email").eq("organization_id", orgId).in("id", ids("contact")) : null,
    ids("company").length ? supabase.from("companies").select("id, name").eq("organization_id", orgId).in("id", ids("company")) : null,
    ids("deal").length ? supabase.from("deals").select("id, name").eq("organization_id", orgId).in("id", ids("deal")) : null,
  ]);
  const records = new Map<string, string>();
  for (const row of leads ? must(leads, "leads") : []) records.set(row.id, row.full_name || row.email || row.phone || "ללא שם");
  for (const row of contacts ? must(contacts, "contacts") : []) records.set(row.id, row.full_name || row.email || "ללא שם");
  for (const row of companies ? must(companies, "companies") : []) records.set(row.id, row.name);
  for (const row of deals ? must(deals, "deals") : []) records.set(row.id, row.name);
  return { people, records };
}
