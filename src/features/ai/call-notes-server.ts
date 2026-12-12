import "server-only";

import { getContact } from "@/features/contacts/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { asCustomValues } from "@/features/custom-fields/types";
import { getDeal } from "@/features/deals/queries";
import { getLead } from "@/features/leads/queries";
import { zoneDate } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

import { CUSTOM_PREFIX, extractableFields, type ExtractField } from "./extract-ai";
import type { ExtractState } from "./extract-server";
import type { AiRecordKind } from "./record-ai";

/**
 * AIX-07: what a conversation summary may propose on this record, read with the person's own session. Null when the
 * person does not read the record. Leads and contacts get AI-05's fields (built-in and active plain custom fields) minus
 * every custom field marked sensitive (PRK-01), so neither its label nor its value goes to the model; a deal gets no
 * fields (AI-05 is offered on leads and contacts only, owner question 703).
 */
export type CallNotesState = ExtractState & { ownerId: string | null };

export async function readCallNotesState(orgId: string, kind: AiRecordKind, recordId: string): Promise<CallNotesState | null> {
  if (kind === "deal") {
    const deal = await getDeal(orgId, recordId);
    return deal ? { fields: [], current: {}, ownerId: null } : null;
  }
  const [record, definitions] = await Promise.all([
    kind === "lead" ? getLead(orgId, recordId) : getContact(orgId, recordId),
    listFieldDefinitions(orgId, kind),
  ]);
  if (!record) return null;
  const custom = asCustomValues(record.custom_fields ?? null);
  const allowed = definitions.filter((d) => d.privacyClass !== "sensitive");
  const fields: ExtractField[] = extractableFields(kind, allowed, custom);
  const row = record as unknown as Record<string, unknown>;
  const current: Record<string, string | null> = {};
  for (const field of fields) {
    const value = field.key.startsWith(CUSTOM_PREFIX) ? custom[field.key.slice(CUSTOM_PREFIX.length)] : row[field.key];
    current[field.key] = value === null || value === undefined ? null : String(value);
  }
  return { fields, current, ownerId: typeof row.owner_id === "string" ? row.owner_id : null };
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
