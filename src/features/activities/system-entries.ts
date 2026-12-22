// FLD-10 part three: timeline entries the app draws itself, in the business's words (pure; unit tested).

import { byGender, withPrefixThe, type OrgTerms } from "@/features/terminology/terms";
import { recordPage, recordTypeNames } from "@/lib/record-types";
import { signatureDocAnchor } from "@/features/signatures/paths";

const SIGNED_DOCUMENT_RECORD_TYPES = ["lead", "contact", "company", "deal"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * SGN-05 (536) א: the signed document's place on its record's card ("למסמך החתום"), from the metadata of a
 * signature_fields_kept entry {document_record_type, document_record_id, signature_document_id}; null when it names none.
 */
export function signedDocumentLink(orgId: string, type: string | null, recordId: string | null, docId: string | null): { href: string; label: string } | null {
  if (!type || !(SIGNED_DOCUMENT_RECORD_TYPES as readonly string[]).includes(type) || !recordId || !UUID.test(recordId) || !docId || !UUID.test(docId)) return null;
  return { href: `${recordPage(type as (typeof SIGNED_DOCUMENT_RECORD_TYPES)[number], orgId, recordId)}#${signatureDocAnchor(docId)}`, label: "למסמך החתום" };
}

/**
 * SPD-03: a lead nobody answered in time went to the next rep (app.check_lead_responses writes the entry with
 * metadata {from_user_id, to_user_id, target_minutes}). Drawn from the metadata; null = keep the stored text.
 */
export function responsePassText(
  meta: { fromUserId: string | null; toUserId: string | null; targetMinutes: number | null },
  names: ReadonlyMap<string, string>,
  terms: OrgTerms,
): string | null {
  const target = meta.targetMinutes;
  if (target === null || !Number.isInteger(target) || target <= 0) return null;
  const from = meta.fromUserId ? names.get(meta.fromUserId) : undefined;
  const to = meta.toUserId ? names.get(meta.toUserId) : undefined;
  const lead = terms.lead;
  return `${lead.theSingular} ${byGender(lead, "הועבר", "הועברה")}${from ? ` מ${from}` : ""}${to ? ` ל${to}` : ""} כי לא נוצר קשר בתוך ${target} דקות`;
}

/**
 * WA-03, owner (753) ב: a WhatsApp message from the number of a closed lead made a new lead; the entry names the earlier
 * lead by id only (metadata {kind: whatsapp_previous_lead, previous_lead_id}). Text in the business's words, and a link to it.
 */
export function previousLeadText(terms: OrgTerms): string {
  const lead = terms.lead;
  return `פנייה חדשה ממספר של ${lead.singular} ${byGender(lead, "קודם", "קודמת")} ${byGender(lead, "שנסגר", "שנסגרה")}.`;
}

export function previousLeadLink(orgId: string, terms: OrgTerms, leadId: string | null): { href: string; label: string } | null {
  if (!leadId || !UUID.test(leadId)) return null;
  return { href: recordPage("lead", orgId, leadId), label: `${withPrefixThe("ל", terms.lead)} ${byGender(terms.lead, "הקודם", "הקודמת")}` };
}

/** A lead converted to a contact. */
export function conversionText(terms: OrgTerms): string {
  return `${terms.lead.theSingular} ${byGender(terms.lead, "הומר", "הומרה")} ל${terms.contact.singular}.`;
}

/** A deal moved to another stage (the stage names when both are known). */
export function stageChangeText(from: string | undefined, to: string | undefined, terms: OrgTerms): string {
  const moved = `${terms.deal.theSingular} ${byGender(terms.deal, "עבר", "עברה")}`;
  return from && to ? `${moved} מהשלב "${from}" לשלב "${to}".` : `${moved} שלב.`;
}

/** The record types a record link field may point at (FLD-06 part B). */
const LINK_TARGET_TYPES = ["lead", "contact", "company", "deal"] as const;

/**
 * FLD-06 part B follow-up (owner, 26 October 2026): a record link emptied because its target was purged
 * (app.record_links_clear_ids writes metadata {kind: record_link_removed, field_key, target_type}). The target's type in the
 * business's words, never the removed record's name; null = keep the stored text.
 */
export function recordLinkRemovedText(targetType: string | null, terms: OrgTerms): string | null {
  if (!targetType || !(LINK_TARGET_TYPES as readonly string[]).includes(targetType)) return null;
  const { singular } = recordTypeNames(targetType as (typeof LINK_TARGET_TYPES)[number], terms);
  return `הקישור ל-${singular} הוסר: הרשומה נמחקה`;
}

/**
 * RVW-209 (ד), owner's answer of 22 December 2026: a merge cancelled the duplicate's messages still waiting to be sent
 * (app.merge_waiting_messages writes the count into the `merged` entry as waiting_messages_cancelled). Null = nothing cancelled.
 */
export function mergedWaitingMessagesLine(count: number | null): string | null {
  if (count === null || !Number.isInteger(count) || count <= 0) return null;
  return count === 1 ? "הודעה ממתינה אחת בוטלה במיזוג (לא נשלחה)." : `${count} הודעות ממתינות בוטלו במיזוג (לא נשלחו).`;
}
