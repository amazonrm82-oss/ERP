import "server-only";

import { errorCode, must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { NO_SYNC, parseSyncStatus, type InboxItem, type SyncStatus } from "./sync";

// DOC-11 / DOC-12: the sync card and the "to assign" list, read with the user's session (the definer and RLS decide).

export async function getSyncStatus(orgId: string): Promise<SyncStatus> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("invoice_documents_sync_status", { p_org: orgId });
  if (error) {
    if (error.code === "42501") return NO_SYNC;
    throw new Error(`invoice_documents_sync_status: ${errorCode(error)}`);
  }
  return parseSyncStatus(data);
}

/** The open rows, oldest first (at most 200 on a page). */
export async function getInboxItems(orgId: string): Promise<InboxItem[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("invoice_document_inbox")
      .select("id, doc_type, number, doc_date, amount_agorot, customer_name, customer_tax_id, customer_email, customer_phone")
      .eq("organization_id", orgId)
      .eq("status", "open")
      .order("doc_date", { ascending: true })
      .order("id", { ascending: true })
      .limit(200),
    "invoice document inbox",
  );
  return (rows ?? []).map((row) => ({
    id: row.id,
    docType: row.doc_type,
    number: row.number,
    date: row.doc_date,
    amountAgorot: row.amount_agorot,
    customerName: row.customer_name,
    customerTaxId: row.customer_tax_id,
    customerEmail: row.customer_email,
    customerPhone: row.customer_phone,
  }));
}
