import "server-only";

import type { FieldObject } from "@/features/custom-fields/types";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { parseConditions, type ValidationRule } from "./rules";

/**
 * FLD-11: the business's validation rules, of one record type or all, oldest first (the order the database judges them).
 * Read with the user's session (every member reads them). A row whose conditions do not parse is left out: the database
 * never stores one (its shape check), so this only guards against a later change of the grammar.
 */
export async function listValidationRules(orgId: string, objectType?: FieldObject): Promise<ValidationRule[]> {
  const supabase = await createClient();
  let query = supabase.from("validation_rules").select("id, object_type, conditions, message, is_active, created_at").eq("organization_id", orgId);
  if (objectType) query = query.eq("object_type", objectType);
  const rows = must(await query.order("created_at", { ascending: true }).order("id", { ascending: true }), "validation rules") ?? [];
  const rules: ValidationRule[] = [];
  for (const row of rows) {
    const conditions = parseConditions(row.conditions);
    if (!conditions) continue;
    rules.push({ id: row.id, objectType: row.object_type as FieldObject, conditions, message: row.message, isActive: row.is_active });
  }
  return rules;
}
