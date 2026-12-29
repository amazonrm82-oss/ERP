import "server-only";

import { isPrivacyClass } from "@/features/privacy-center/classes";
import { listMembers } from "@/features/settings/queries";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/server";

import { isComputedType, parseComputedConfig, withRollupFormat } from "@/features/computed-fields/config";

import { parseCondition } from "./conditions";
import { parseOptionColors } from "./status-colors";
import { parseAiValuesCount, type AiFieldValues } from "./ai-values";
import { parseFieldUsage } from "./usage";
import { isFieldType, isLinkTarget, isRecordFieldObject, type FieldDefinition, type FieldOwner } from "./types";
import { serverLog } from "@/lib/log-server";
import { errorCode } from "@/lib/db-read";

/** Custom field definitions of one object type, in order. Active ones only unless asked. */
export async function listFieldDefinitions(
  orgId: string,
  // PRD-01 follow-up: products too
  objectType: FieldOwner,
  // IMP-04: a background import reads with the ordering person's own client (there are no request cookies there)
  options: { includeInactive?: boolean; client?: SupabaseClient<Database> } = {},
): Promise<FieldDefinition[]> {
  const supabase = options.client ?? (await createClient());
  let query = supabase
    .from("field_definitions")
    .select("id, key, label, field_type, options, is_required, is_active, help_text, position, is_unique, is_read_only, default_value, condition, condition_removed_at, option_colors, link_target, privacy_class, computed")
    .eq("organization_id", orgId)
    .eq("object_type", objectType);
  if (!options.includeInactive) {
    query = query.eq("is_active", true);
  }
  const { data, error } = await query.order("position", { ascending: true }).order("created_at", { ascending: true });
  if (error) {
    throw new Error(`field definitions query failed: ${errorCode(error)}`);
  }
  const definitions: FieldDefinition[] = data
    .filter((row) => isFieldType(row.field_type))
    .map((row) => {
      const options = Array.isArray(row.options) ? row.options.filter((o): o is string => typeof o === "string") : [];
      return {
      id: row.id,
      key: row.key,
      label: row.label,
      type: row.field_type as FieldDefinition["type"],
      options,
      ...(row.field_type === "status" ? { optionColors: parseOptionColors(row.option_colors, options) } : {}),
      isRequired: row.is_required,
      isActive: row.is_active,
      helpText: row.help_text,
      isUnique: row.is_unique,
      isReadOnly: row.is_read_only,
      defaultValue: row.default_value,
      condition: parseCondition(row.condition),
      conditionRemovedAt: row.condition_removed_at,
      privacyClass: isPrivacyClass(row.privacy_class) ? row.privacy_class : null,
      // FLD-06 part B
      ...(row.field_type === "record_link" ? { linkTarget: isLinkTarget(row.link_target) ? row.link_target : null } : {}),
      ...(row.field_type === "record_link" || row.field_type === "file" ? { orgId } : {}),
      // FLD-12
      ...(isComputedType(row.field_type) && isRecordFieldObject(objectType) ? { computed: withRollupFormat(objectType, parseComputedConfig(row.computed)) } : {}),
      };
    });
  // FLD-12 (543) ב: whether the reader sees every record (then a roll-up sorts by its stored figure), else "partial"; a
  // failed read counts as partial (the safe side: no stored figure, the line shown)
  if (definitions.some((field) => field.computed?.kind === "rollup")) {
    const { data: full, error: fullError } = await supabase.rpc("computed_full_view", { p_org: orgId });
    if (fullError) await serverLog("error", "computed_fields.full_view_failed", { org_id: orgId, code: fullError.code });
    const partial = fullError ? true : full !== true;
    for (const field of definitions) {
      if (field.computed?.kind === "rollup") field.computed = { ...field.computed, partial };
    }
  }
  // a "user" field picks one of the business's members (FLD-01); a former member keeps their name
  if (definitions.some((field) => field.type === "user")) {
    const members = await listMembers(orgId);
    const choices = members.map((m) => ({ value: m.userId, label: m.status === "active" ? m.name : `${m.name} (לא פעיל)` }));
    for (const field of definitions) if (field.type === "user") field.choices = choices;
  }
  return definitions;
}

/**
 * FLD (owner, 9 November 2026): for owners and admins, what keeps each field of a record type from being
 * deleted (public.custom_field_usage, counts only), by field id. A field with no entry may be deleted.
 * Null when the read failed: the page still shows, with every "מחיקה" off (the database refuses anyway).
 */
export async function getFieldUsage(orgId: string, objectType: FieldOwner): Promise<Record<string, string[]> | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("custom_field_usage", { p_org: orgId, p_object: objectType });
  if (error) {
    await serverLog("error", "custom_fields.usage_read_failed", { org_id: orgId, code: error.code });
    return null;
  }
  return parseFieldUsage(data);
}

/**
 * Owner (815) ב: how many values an AI step wrote into each sensitive field of the list (lead, contact and deal fields
 * only; AI steps write nothing else), for owners and admins. Counts only; a field that fails to read is left out (one
 * redacted line), so the page never breaks.
 */
export async function getAiFieldValues(orgId: string, objectType: FieldOwner, fields: FieldDefinition[]): Promise<Record<string, AiFieldValues>> {
  if (objectType === "company" || objectType === "product") return {};
  const sensitive = fields.filter((field) => field.privacyClass === "sensitive");
  if (sensitive.length === 0) return {};
  const supabase = await createClient();
  const answers = await Promise.all(
    sensitive.map(async (field) => {
      const { data, error } = await supabase.rpc("ai_field_values_count", { p_org: orgId, p_field: field.id });
      if (error) {
        await serverLog("error", "custom_fields.ai_values_read_failed", { org_id: orgId, code: error.code });
        return null;
      }
      const values = parseAiValuesCount(data);
      return values ? ([field.id, values] as const) : null;
    }),
  );
  return Object.fromEntries(answers.filter((answer) => answer !== null));
}
