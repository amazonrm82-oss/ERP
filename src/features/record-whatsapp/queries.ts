import "server-only";

import { listCloudTemplates, type CloudTemplate } from "@/features/whatsapp/cloud/template-queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { RecordWhatsAppKind } from "./logic";

export type RecordWhatsAppSetup = {
  // the number the message goes to (the record's own; a deal's contact's), as typed
  phone: string;
  // the newest inbound WhatsApp message on that record (the customer's 24-hour window opens from it); null = never
  lastInboundAt: string | null;
  templates: CloudTemplate[];
};

/**
 * WA-03 outbound: what the card's "WhatsApp מהמערכת" needs, with the user's session: whether the business may send at all
 * (public.whatsapp_send_ready: the key, a live verified number, a loaded wallet; booleans only), the record's phone, the newest
 * inbound WhatsApp message on it (read under the messages policy) and the approved templates. null = nothing to offer.
 */
export async function getRecordWhatsAppSetup(orgId: string, kind: RecordWhatsAppKind, recordId: string): Promise<RecordWhatsAppSetup | null> {
  const supabase = await createClient();
  const ready = await supabase.rpc("whatsapp_send_ready", { p_org: orgId });
  if (ready.error || !ready.data || typeof ready.data !== "object" || Array.isArray(ready.data) || (ready.data as Record<string, unknown>).ready !== true) {
    return null;
  }
  let leadId: string | null = null;
  let contactId: string | null = null;
  let phone: string | null = null;
  if (kind === "lead") {
    const row = must(
      await supabase.from("leads").select("id, phone, phone_e164").eq("organization_id", orgId).eq("id", recordId).is("deleted_at", null).maybeSingle(),
      "record whatsapp lead",
    );
    if (!row?.phone_e164) return null;
    leadId = row.id;
    phone = row.phone?.trim() || row.phone_e164;
  } else {
    let id: string | null = recordId;
    if (kind === "deal") {
      const deal = must(await supabase.from("deals").select("contact_id").eq("organization_id", orgId).eq("id", recordId).is("deleted_at", null).maybeSingle(), "record whatsapp deal");
      id = deal?.contact_id ?? null;
    }
    if (!id) return null;
    const row = must(
      await supabase.from("contacts").select("id, phone, phone_e164").eq("organization_id", orgId).eq("id", id).is("deleted_at", null).maybeSingle(),
      "record whatsapp contact",
    );
    if (!row?.phone_e164) return null;
    contactId = row.id;
    phone = row.phone?.trim() || row.phone_e164;
  }
  let query = supabase
    .from("messages")
    .select("occurred_at")
    .eq("organization_id", orgId)
    .eq("channel", "whatsapp")
    .eq("direction", "inbound")
    .order("occurred_at", { ascending: false })
    .limit(1);
  query = leadId ? query.eq("lead_id", leadId) : query.eq("contact_id", contactId as string);
  const [last, templates] = await Promise.all([query, listCloudTemplates(orgId)]);
  // the window is a nicety for the screen (the database judges it again): a failed read shows it as closed
  const lastInboundAt = last.error ? null : (last.data[0]?.occurred_at ?? null);
  return { phone: phone as string, lastInboundAt, templates: templates.filter((t) => t.status === "approved") };
}
