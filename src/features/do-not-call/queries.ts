import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { DO_NOT_CALL_BATCH, type DoNotCallKind } from "./model";

/**
 * CNS-12: the ids among these leads or contacts whose primary phone is marked "אל תתקשר", read with the user's session
 * (public.do_not_call_records is security invoker: only records the person reads are answered). A failed read never
 * breaks the page: those records count as not marked, and one line is logged.
 */
export async function getDoNotCall(orgId: string, kind: DoNotCallKind, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const found = new Set<string>();
  if (unique.length === 0) return found;
  const supabase = await createClient();
  for (let start = 0; start < unique.length; start += DO_NOT_CALL_BATCH) {
    const chunk = unique.slice(start, start + DO_NOT_CALL_BATCH);
    const { data, error } = await supabase.rpc("do_not_call_records", { p_org: orgId, p_kind: kind, p_ids: chunk });
    if (error) {
      await serverLog("warn", "do_not_call.read_failed", { org_id: orgId, kind, code: error.code ?? "unknown" });
      continue;
    }
    for (const id of data ?? []) found.add(id);
  }
  return found;
}

/** One record: is its primary phone marked? */
export async function isDoNotCall(orgId: string, kind: DoNotCallKind, id: string): Promise<boolean> {
  return (await getDoNotCall(orgId, kind, [id])).has(id);
}

/** Leads and contacts together (a list that mixes them): the keys `lead:<id>` / `contact:<id>` that are marked. */
export async function getDoNotCallKeys(orgId: string, items: ReadonlyArray<{ kind: DoNotCallKind; id: string }>): Promise<Set<string>> {
  const [leads, contacts] = await Promise.all([
    getDoNotCall(orgId, "lead", items.filter((item) => item.kind === "lead").map((item) => item.id)),
    getDoNotCall(orgId, "contact", items.filter((item) => item.kind === "contact").map((item) => item.id)),
  ]);
  return new Set([...[...leads].map((id) => `lead:${id}`), ...[...contacts].map((id) => `contact:${id}`)]);
}

/** CON-01: the contact_channels row ids of a contact's further phones that are marked (the same fail-soft read). */
export async function getDoNotCallChannels(orgId: string, contactId: string): Promise<string[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("do_not_call_channels", { p_org: orgId, p_contact: contactId });
  if (error) {
    await serverLog("warn", "do_not_call.read_failed", { org_id: orgId, kind: "contact_channels", code: error.code ?? "unknown" });
    return [];
  }
  return data ?? [];
}
