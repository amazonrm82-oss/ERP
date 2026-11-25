import "server-only";

import { cache } from "react";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isRecurringCycleDocument, type RecurringCycleDocument } from "./settings";

export type AutoDocumentSettings = { recurringCycleDocument: RecurringCycleDocument };

/** SUB-02: the business's automatic documents, read with the user's session; no row or an unknown value = off. */
export const getAutoDocumentSettings = cache(async (orgId: string): Promise<AutoDocumentSettings> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_document_settings").select("recurring_cycle_document").eq("organization_id", orgId).maybeSingle(),
    "automatic documents",
  );
  return { recurringCycleDocument: isRecurringCycleDocument(row?.recurring_cycle_document) ? row.recurring_cycle_document : "none" };
});
