import "server-only";

import { logRecordView } from "@/features/record-views/log-server";

/**
 * PRV-05: opening a custom object record is a view of the person it is about: its linked contact, else its deal (the first
 * public.record_view_log writes for; outside sensitive information mode nothing is written). A record with no link is
 * about no person and logs nothing. Never throws.
 */
export async function logCustomObjectRecordView(orgId: string, record: { contactId: string | null; dealId: string | null }): Promise<void> {
  if (record.contactId && (await logRecordView(orgId, "contact", record.contactId))) return;
  if (record.dealId) await logRecordView(orgId, "deal", record.dealId);
}
