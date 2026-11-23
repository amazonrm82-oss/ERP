import "server-only";

import { cache } from "react";

import { canIssueDocuments, canRecordDocuments } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { CustomerLookup } from "./customer";

// DOC-15: what the documents card needs to offer "שליחה ללקוח", read with the user's session.

export type DocumentDelivery = "system" | "provider";

/** Owner (413) ג: how a document goes to the customer by email; no settings row or an unknown value = our system. */
export const getDocumentDelivery = cache(async (orgId: string): Promise<DocumentDelivery> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_document_settings").select("document_delivery").eq("organization_id", orgId).maybeSingle(),
    "document delivery",
  );
  return row?.document_delivery === "provider" ? "provider" : "system";
});

/**
 * Whether the person may send a document's link: the database's rule (whoever records documents, or issues them by role or
 * the issue key); the database judges again, with the document's own reading rule.
 */
export const canSendDocuments = cache(async (orgId: string, canRecord: boolean): Promise<boolean> => {
  if (canRecord) return true;
  const [context, granted] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId)]);
  return context.canWrite && canIssueDocuments(context.role, granted);
});

/**
 * The rights of a document's link by role and personal keys only, without the plan key or a writable business: whoever may
 * see and turn off a link that exists (the database judges again, with the document's own reading rule).
 */
export const canManageDocumentLinks = cache(async (orgId: string): Promise<boolean> => {
  const [context, granted] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId)]);
  return canRecordDocuments(context.role, granted) || canIssueDocuments(context.role, granted);
});

/** Which of these documents have a link (made and not turned off) that the person may see and turn off. */
export async function existingDocumentLinks(orgId: string, documentIds: readonly string[]): Promise<Set<string>> {
  const ids = [...new Set(documentIds)].slice(0, 200);
  if (ids.length === 0) return new Set();
  const supabase = await createClient();
  const found = must(await supabase.rpc("document_links_existing", { p_org: orgId, p_documents: ids }), "document links");
  return new Set(found ?? []);
}

export type DocumentRecipient = { name: string | null; phoneE164: string | null; email: string | null };

/**
 * The lookup for documentCustomerId (customer.ts): the live deals and live contacts the person reads (RLS), so the card's
 * "email from the system" follows the database's customer rule (the contact, else the deal's contact).
 */
export async function documentCustomerLookup(
  orgId: string,
  docs: readonly { contactId: string | null; dealId: string | null }[],
): Promise<CustomerLookup> {
  const supabase = await createClient();
  const dealIds = [...new Set(docs.flatMap((d) => (!d.contactId && d.dealId ? [d.dealId] : [])))].slice(0, 200);
  const deals = new Map<string, string | null>();
  if (dealIds.length > 0) {
    const rows = must(
      await supabase.from("deals").select("id, contact_id").eq("organization_id", orgId).in("id", dealIds).is("deleted_at", null),
      "document deals",
    );
    for (const row of rows) deals.set(row.id, row.contact_id);
  }
  const contactIds = [
    ...new Set([...docs.flatMap((d) => (d.contactId ? [d.contactId] : [])), ...[...deals.values()].filter((id): id is string => Boolean(id))]),
  ].slice(0, 400);
  const contacts = new Map<string, string | null>();
  if (contactIds.length > 0) {
    const rows = must(
      await supabase.from("contacts").select("id, email").eq("organization_id", orgId).in("id", contactIds).is("deleted_at", null),
      "document customers",
    );
    for (const row of rows) contacts.set(row.id, row.email);
  }
  return { deals, contacts };
}

/** The documents' contacts the person reads (RLS): the name, number and address the message goes to. */
export async function documentRecipients(orgId: string, contactIds: readonly string[]): Promise<Map<string, DocumentRecipient>> {
  const ids = [...new Set(contactIds)];
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  // a card lists at most 100 documents, so at most 100 contacts
  const rows = must(
    await supabase.from("contacts").select("id, full_name, phone_e164, email").eq("organization_id", orgId).in("id", ids.slice(0, 200)),
    "document recipients",
  );
  return new Map(rows.map((c) => [c.id, { name: c.full_name, phoneE164: c.phone_e164, email: c.email }]));
}

export type DocumentSendOutcome = { outcome: string; channel: "email" | "sms" | null };

/**
 * DOC-15 (owner (453) ב): what the system did with each provider-issued document's automatic message (public.document_send_outcomes:
 * the documents the person reads, outcome and channel only). A document without a row was never sent automatically.
 */
export async function documentSendOutcomes(orgId: string, documentIds: readonly string[]): Promise<Map<string, DocumentSendOutcome>> {
  const ids = [...new Set(documentIds)].slice(0, 200);
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const answer = must(await supabase.rpc("document_send_outcomes", { p_org: orgId, p_documents: ids }), "document send outcomes");
  const map = new Map<string, DocumentSendOutcome>();
  for (const [id, value] of Object.entries((answer ?? {}) as Record<string, { outcome?: unknown; channel?: unknown }>)) {
    if (typeof value?.outcome !== "string") continue;
    map.set(id, { outcome: value.outcome, channel: value.channel === "email" || value.channel === "sms" ? value.channel : null });
  }
  return map;
}

/** The documents marked "לא נשלח ללקוח": every automatic outcome but queued and sent. */
export function notSentIds(outcomes: ReadonlyMap<string, DocumentSendOutcome>): Set<string> {
  return new Set([...outcomes].filter(([, value]) => value.outcome !== "queued" && value.outcome !== "sent").map(([id]) => id));
}
