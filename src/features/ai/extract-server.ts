import "server-only";

import { getContact } from "@/features/contacts/queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { asCustomValues } from "@/features/custom-fields/types";
import { getDeal } from "@/features/deals/queries";
import { getLead } from "@/features/leads/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { zonedText } from "./record-ai";
import {
  CUSTOM_PREFIX,
  dealAmountShown,
  EXTRACT_NOTE_TYPES,
  extractableFields,
  STAGE_FIELD_KEY,
  stageChoices,
  type AiExtractKind,
  type ExtractField,
  type StageTarget,
} from "./extract-ai";

export type ExtractState = {
  fields: ExtractField[];
  current: Record<string, string | null>;
  // the record's owner (the edit hint canEditRecordHint reads)
  ownerId: string | null;
  // a deal's own pipeline's stages in order ([] for a lead or contact)
  stages: StageTarget[];
  // fields whose value the system works out (a deal's amount while amount_auto is on): a proposal says applying replaces it
  computedKeys: string[];
};

async function readRecord(orgId: string, kind: AiExtractKind, recordId: string) {
  if (kind === "lead") return getLead(orgId, recordId);
  if (kind === "contact") return getContact(orgId, recordId);
  return getDeal(orgId, recordId);
}

/**
 * AI-05 / AIX-07: the fields an extraction may fill on this lead, contact or deal and what each holds now, read with the
 * person's own session; never a sensitive custom field (owner (738) ב, extractableFields). A deal's amount is shown in
 * shekels and its stage by name, among its own pipeline's stages. Null when the person does not read the record.
 */
export async function readExtractState(orgId: string, kind: AiExtractKind, recordId: string): Promise<ExtractState | null> {
  const [record, definitions, terms] = await Promise.all([readRecord(orgId, kind, recordId), listFieldDefinitions(orgId, kind), getOrgTerms(orgId)]);
  if (!record) return null;
  const custom = asCustomValues(record.custom_fields ?? null);
  const row = record as unknown as Record<string, unknown>;
  const stages: StageTarget[] =
    kind === "deal" && Array.isArray(row.stages)
      ? (row.stages as Array<{ id: string; name: string; kind: StageTarget["kind"] }>).map((s) => ({ id: s.id, name: s.name.trim(), kind: s.kind }))
      : [];
  // a name that repeats in the pipeline is marked with its kind, or left out (stageChoices)
  const choices = stageChoices(stages);
  const fields = extractableFields(
    kind,
    definitions,
    custom,
    choices.map((c) => c.label),
    terms.deal,
  );
  const current: Record<string, string | null> = {};
  for (const field of fields) {
    let value: unknown;
    if (field.key.startsWith(CUSTOM_PREFIX)) value = custom[field.key.slice(CUSTOM_PREFIX.length)];
    else if (kind === "deal" && field.key === "amount") value = dealAmountShown(row);
    else if (kind === "deal" && field.key === STAGE_FIELD_KEY)
      value = choices.find((c) => c.stage.id === row.stage_id)?.label ?? stages.find((s) => s.id === row.stage_id)?.name ?? null;
    else value = row[field.key];
    current[field.key] = value === null || value === undefined ? null : String(value);
  }
  const computedKeys = kind === "deal" && row.amount_auto === true ? ["amount"] : [];
  return { fields, current, ownerId: typeof row.owner_id === "string" ? row.owner_id : null, stages, computedKeys };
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
