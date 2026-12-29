import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";

import { BASE_LOCALE, isCustomerLocale, type CustomerLocale } from "./locale";
import { keptPdfLocale } from "./pdf";

type Client = SupabaseClient<Database>;

/**
 * HEB-07 (681) ב: the customer's language for a PDF that staff make (a quote's PDF as sent, its signed PDF, an order's PDF,
 * a signed document, the staff's statement), read with the person's OWN session (no migration, no service key). The rule of
 * app.customer_locale (021464), keep in step: ONE person decides, the named contact when there is one, else the deal's
 * contact, else the lead; 'en' (a language we have a file for) only when that person prefers it, else Hebrew. A named contact
 * or deal the session cannot read answers Hebrew (the deal and the lead are asked only when no contact is named); any read error
 * answers Hebrew, so a PDF is never held up.
 */
export async function staffCustomerLocale(
  supabase: Client,
  orgId: string,
  people: { contactId?: string | null; dealId?: string | null; leadId?: string | null },
): Promise<CustomerLocale> {
  try {
    const pick = (value: unknown): CustomerLocale => (isCustomerLocale(value) ? value : BASE_LOCALE);
    if (people.contactId) {
      // a named contact alone decides (app.customer_locale); one the session cannot read answers Hebrew, never the next person
      const { data, error } = await supabase.from("contacts").select("preferred_locale").eq("organization_id", orgId).eq("id", people.contactId).maybeSingle();
      if (error || !data) return BASE_LOCALE;
      return pick(data.preferred_locale);
    }
    if (people.dealId) {
      const deal = await supabase.from("deals").select("contact_id").eq("organization_id", orgId).eq("id", people.dealId).maybeSingle();
      // a named deal the session cannot read answers Hebrew too (the database would ask its contact)
      if (deal.error || !deal.data) return BASE_LOCALE;
      if (deal.data?.contact_id) {
        const { data, error } = await supabase.from("contacts").select("preferred_locale").eq("organization_id", orgId).eq("id", deal.data.contact_id).maybeSingle();
        // the deal's contact decides as the named one does: unreadable = Hebrew
        if (error || !data) return BASE_LOCALE;
        return pick(data.preferred_locale);
      }
    }
    if (people.leadId) {
      const { data, error } = await supabase.from("leads").select("preferred_locale").eq("organization_id", orgId).eq("id", people.leadId).maybeSingle();
      if (error) return BASE_LOCALE;
      if (data) return pick(data.preferred_locale);
    }
  } catch {
    // a thrown read answers Hebrew: the PDF is still made
  }
  return BASE_LOCALE;
}

/**
 * Owner (690) ב: the language a remake of this document's stored PDF is rendered in, the one its file was originally made in
 * (public.pdf_kept_locale, 021471, with the person's own session: kept even after the file itself was removed). Only the
 * database's real answer counts: when no language was kept (a file made before 021471) it answers the document's customer's
 * language (app.customer_locale_kept, _customer_locale_send_time.sql). A read error, a throw, or a
 * document the session cannot read (null) answers null: the caller makes nothing and the person tries again (review 1, the
 * review-M1 pattern of the sent-state read), never a remake in a guessed language.
 */
export async function keptDocumentPdfLocale(
  supabase: Client,
  orgId: string,
  doc: { quoteId?: string; orderId?: string; signatureDocumentId?: string },
): Promise<CustomerLocale | null> {
  try {
    const { data, error } = await supabase.rpc("pdf_kept_locale", {
      p_org: orgId,
      p_quote: doc.quoteId ?? null,
      p_order: doc.orderId ?? null,
      p_signature_document: doc.signatureDocumentId ?? null,
    });
    if (error || typeof data !== "string") return null;
    return keptPdfLocale(data);
  } catch {
    return null;
  }
}
