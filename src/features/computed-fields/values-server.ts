import "server-only";

import type { Json } from "@/lib/database.types";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { asCustomValues, type CustomValues, type FieldObject } from "@/features/custom-fields/types";

// FLD-12: the formula and roll-up values of records, from public.computed_field_values with the user's session (the
// records and every linked row are read under the user's RLS). A failed read shows the fields empty and logs one line;
// it never breaks the page.
// at most 200 ids a call (the database's cap); longer lists (an export chunk) are asked in parts
const MAX_IDS = 200;

/** {record id: {field key: value}}; empty when the business has no formula or roll-up field of the type. */
export async function computedValues(orgId: string, type: FieldObject, ids: string[]): Promise<Record<string, CustomValues>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return {};
  const supabase = await createClient();
  const out: Record<string, CustomValues> = {};
  for (let from = 0; from < unique.length; from += MAX_IDS) {
    const { data, error } = await supabase.rpc("computed_field_values", { p_org: orgId, p_type: type, p_ids: unique.slice(from, from + MAX_IDS) });
    if (error) {
      await serverLog("error", "computed_fields.read_failed", { org_id: orgId, code: error.code });
      return {};
    }
    for (const [id, values] of Object.entries(asCustomValues(data))) out[id] = asCustomValues(values ?? null);
  }
  return out;
}

/** The rows with their computed values added to their custom values (for cards, list cells and exports). */
export async function withComputedValues<R extends { id: string; customFields: Json }>(orgId: string, type: FieldObject, rows: R[]): Promise<R[]> {
  const computed = await computedValues(orgId, type, rows.map((row) => row.id));
  if (Object.keys(computed).length === 0) return rows;
  return rows.map((row) => {
    const extra = computed[row.id];
    return extra && Object.keys(extra).length > 0 ? { ...row, customFields: { ...asCustomValues(row.customFields), ...extra } as Json } : row;
  });
}
