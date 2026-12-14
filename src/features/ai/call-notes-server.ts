import "server-only";

import { zoneDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

import { readExtractState, type ExtractState } from "./extract-server";
import type { AiRecordKind } from "./record-ai";

/**
 * AIX-07: what a conversation summary may propose on this record, read with the person's own session: AI-05's fields of
 * the lead, contact or (owner (737) ב) deal, through the same reader, so no sensitive custom field goes to the model
 * (owner (738) ב: neither its label nor its value). Null when the person does not read the record.
 */
export type CallNotesState = ExtractState;

export async function readCallNotesState(orgId: string, kind: AiRecordKind, recordId: string): Promise<CallNotesState | null> {
  return readExtractState(orgId, kind, recordId);
}

/** The business's today ("YYYY-MM-DD") in its own time zone, read with the person's session; Israel's when unknown. */
export async function businessToday(orgId: string): Promise<{ today: string; timeZone: string | undefined }> {
  const supabase = await createClient();
  // a failed read falls back to Israel's zone (the AI layer reads the business again anyway)
  const { data, error } = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  const timeZone = (!error && data?.timezone) || undefined;
  try {
    return { today: zoneDate(new Date(), timeZone), timeZone };
  } catch {
    return { today: zoneDate(new Date()), timeZone: undefined };
  }
}
