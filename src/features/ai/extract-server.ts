import "server-only";

import { getContact } from "@/features/contacts/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { asCustomValues } from "@/features/custom-fields/types";
import { getLead } from "@/features/leads/queries";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { zonedText } from "./record-ai";
import { CUSTOM_PREFIX, EXTRACT_NOTE_TYPES, extractableFields, type AiExtractKind, type ExtractField } from "./extract-ai";

export type ExtractState = { fields: ExtractField[]; current: Record<string, string | null> };

/**
 * AI-05: the fields an extraction may fill on this lead or contact and what each holds now, read with the person's own
 * session. Null when the person does not read the record.
 */
export async function readExtractState(orgId: string, kind: AiExtractKind, recordId: string): Promise<ExtractState | null> {
  const [record, definitions] = await Promise.all([
    kind === "lead" ? getLead(orgId, recordId) : getContact(orgId, recordId),
    listFieldDefinitions(orgId, kind),
  ]);
  if (!record) return null;
  const custom = asCustomValues(record.custom_fields ?? null);
  const fields = extractableFields(kind, definitions, custom);
  const row = record as unknown as Record<string, unknown>;
  const current: Record<string, string | null> = {};
  for (const field of fields) {
    const value = field.key.startsWith(CUSTOM_PREFIX) ? custom[field.key.slice(CUSTOM_PREFIX.length)] : row[field.key];
    current[field.key] = value === null || value === undefined ? null : String(value);
  }
  return { fields, current };
}

/**
 * AI-05: the record's newest notes the person may pick as the text to read (20), read with their session; someone
 * else's private note is never offered (owners and admins read them on screen). Each is named by its date and start.
 */
export async function listExtractNotes(orgId: string, kind: AiExtractKind, recordId: string, userId: string, timeZone: string): Promise<Array<{ id: string; label: string }>> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("activities")
      .select("id, body, occurred_at, is_private, created_by")
      .eq("organization_id", orgId)
      .eq(SUBJECT_COLUMN[kind], recordId)
      .in("type", [...EXTRACT_NOTE_TYPES])
      .not("body", "is", null)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(20),
    "ai extract notes",
  );
  return rows
    .filter((row) => !(row.is_private && row.created_by !== userId) && (row.body ?? "").trim() !== "")
    .map((row) => {
      const start = (row.body ?? "").replace(/\s+/g, " ").trim();
      return { id: row.id, label: `${zonedText(row.occurred_at, timeZone, false)}: ${start.length > 60 ? `${start.slice(0, 60)}…` : start}` };
    });
}
