import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { customerPriceList } from "@/features/deal-lines/queries";
import { conversionRateBp, isDealLineSource, type DealLineSource, type NamedPriceList } from "@/features/deal-lines/pricing";
import { isBilling } from "@/features/deal-lines/recurring";
import { OWNER_SORT_MAX_ROWS, withOwnerSortGuard } from "@/features/list-sort/owner-sort";
import { isBundleDisplay, parseBundleItems, type BundleDisplay, type BundlePartSnapshot } from "@/features/products/bundle";
import { withBundleDefaults } from "@/features/products/bundle-server";
import type { Billing } from "@/features/products/schema";
import { chargesVat, isVatStatus } from "@/features/tax/status";
import { documentVat, type DocumentVat, type VatRate } from "@/features/tax/rates";
import type { Database } from "@/lib/database.types";
import { DbReadError, must, errorCode } from "@/lib/db-read";
import { readAllPagesByIds } from "@/lib/paged-read";
import { PAGE_SIZE } from "@/lib/search";
import type { Sort } from "@/lib/sort";
import { createClient } from "@/lib/supabase/server";

import { bankFromSnapshot, type DocumentBank } from "./bank";
import { quoteAcceptDealOf, type QuoteAcceptDeal } from "./accept-deal";
import { QUOTE_DEFAULT_SORT, QUOTE_SORT_COLUMNS, type QuoteSortKey } from "./list";
import { withoutSuperseded } from "./addenda";
import type { ScheduleStep } from "./schedule";
import type { QuoteViews } from "./views";
import { quoteCustomerName } from "./share";
import { isNoVatReason, isQuoteStatus, type NoVatReason, type QuoteStatus } from "./schema";

type Client = SupabaseClient<Database>;

export type Quote = {
  id: string;
  title: string;
  status: QuoteStatus;
  dealId: string | null;
  contactId: string | null;
  companyId: string | null;
  ownerId: string | null;
  quoteDate: string;
  validUntil: string | null;
  pricesIncludeVat: boolean;
  noVatReason: NoVatReason | null;
  noVatNote: string | null;
  discountBp: number | null;
  discountAgorot: number | null;
  notes: string | null;
  terms: string | null;
  vatRateBp: number | null;
  subtotalAgorot: number;
  discountTotalAgorot: number;
  netTotalAgorot: number;
  vatAgorot: number;
  totalAgorot: number;
  createdAt: string;
  // QUO-07: set when it is sent; the customer as named then; "הלקוח נמחק" once its record is purged
  numberDisplay: string | null;
  sentAt: string | null;
  customerName: string | null;
  customerContactName: string | null;
  customerDeletedAt: string | null;
  // QUO-12: the quote this one is a newer version of
  previousId: string | null;
  // GAP-10: the accepted quote this one adds to
  addendumOf: string | null;
  // QUO-11: cancelled after the customer accepted, and why
  cancelledFrom: string | null;
  cancelReason: string | null;
  // TAX-02: the business's bank details as stored when it was sent (null on a draft and on a quote sent before)
  bankDetails: DocumentBank | null;
  // QUO-21: the names of the quote's 2..3 alternatives (null or absent = none)
  alternativeNames?: string[] | null;
};

export type QuoteLine = {
  id: string;
  position: number;
  kind: "item" | "group";
  productId: string | null;
  name: string;
  description: string | null;
  unitName: string | null;
  quantity: number;
  unitPriceAgorot: number;
  discountBp: number | null;
  discountAgorot: number | null;
  vatExempt: boolean;
  billing: Billing;
  isOptional: boolean;
  optionalSelected: boolean;
  source: DealLineSource;
  priceListId: string | null;
  priceListName: string | null;
  // PL-04 (owner (914) א): the special price a "customer_price" line names (absent where not read)
  customerPriceId?: string | null;
  totalAgorot: number;
  // PRD-09: a bundle line's display (null on any other line) and its parts as kept when the line was added
  bundleDisplay: BundleDisplay | null;
  bundleParts: BundlePartSnapshot[];
  // PKG-06: a punch card line's service recipient (null = the payer); read on the document's own page only
  recipientId?: string | null;
  // PKG-06 (owner (156) א): the recipient's name as sent (taken when the quote is sent or the order numbered); null otherwise
  recipientName?: string | null;
  // QUO-21: the alternative the line belongs to (1..3; null or absent = counted in every alternative)
  alternative?: number | null;
};

const QUOTE_COLUMNS =
  "id, title, status, deal_id, contact_id, company_id, owner_id, quote_date, valid_until, prices_include_vat, no_vat_reason, no_vat_note, discount_bp, discount_agorot, notes, terms, vat_rate_bp, subtotal_agorot, discount_total_agorot, net_total_agorot, vat_agorot, total_agorot, created_at, number_display, sent_at, customer_name, customer_contact_name, customer_deleted_at, previous_id, addendum_of, cancelled_from, cancel_reason, bank_details, alternative_names";

type QuoteDbRow = Database["public"]["Tables"]["quotes"]["Row"];
type LineDbRow = Database["public"]["Tables"]["quote_lines"]["Row"];

function toQuote(row: Pick<QuoteDbRow, keyof QuoteDbRow>): Quote {
  return {
    id: row.id,
    title: row.title,
    // the check constraints hold these to the lists in schema.ts
    status: isQuoteStatus(row.status) ? row.status : "draft",
    dealId: row.deal_id,
    contactId: row.contact_id,
    companyId: row.company_id,
    ownerId: row.owner_id,
    quoteDate: row.quote_date,
    validUntil: row.valid_until,
    pricesIncludeVat: row.prices_include_vat,
    noVatReason: isNoVatReason(row.no_vat_reason) ? row.no_vat_reason : null,
    noVatNote: row.no_vat_note,
    discountBp: row.discount_bp,
    discountAgorot: row.discount_agorot === null ? null : Number(row.discount_agorot),
    notes: row.notes,
    terms: row.terms,
    vatRateBp: row.vat_rate_bp,
    subtotalAgorot: Number(row.subtotal_agorot),
    discountTotalAgorot: Number(row.discount_total_agorot),
    netTotalAgorot: Number(row.net_total_agorot),
    vatAgorot: Number(row.vat_agorot),
    totalAgorot: Number(row.total_agorot),
    createdAt: row.created_at,
    numberDisplay: row.number_display,
    sentAt: row.sent_at,
    customerName: row.customer_name,
    customerContactName: row.customer_contact_name,
    customerDeletedAt: row.customer_deleted_at,
    previousId: row.previous_id,
    addendumOf: row.addendum_of,
    cancelledFrom: row.cancelled_from,
    cancelReason: row.cancel_reason,
    bankDetails: bankFromSnapshot(row.bank_details),
    alternativeNames: row.alternative_names ?? null,
  };
}

const LINE_COLUMNS =
  "id, position, kind, product_id, name, description, unit_name, quantity, unit_price_agorot, discount_bp, discount_agorot, vat_exempt, billing, is_optional, optional_selected, price_source, price_list_id, price_list_name, customer_price_id, total_agorot, bundle_display, bundle_items, recipient_contact_id, recipient_name, alternative";

function toLine(row: Pick<LineDbRow, keyof LineDbRow>): QuoteLine {
  return {
    id: row.id,
    position: row.position,
    kind: row.kind === "group" ? "group" : "item",
    productId: row.product_id,
    name: row.name,
    description: row.description,
    unitName: row.unit_name,
    quantity: Number(row.quantity),
    unitPriceAgorot: Number(row.unit_price_agorot),
    discountBp: row.discount_bp,
    discountAgorot: row.discount_agorot === null ? null : Number(row.discount_agorot),
    vatExempt: row.vat_exempt,
    billing: isBilling(row.billing) ? row.billing : "one_time",
    isOptional: row.is_optional,
    optionalSelected: row.optional_selected,
    source: isDealLineSource(row.price_source) ? row.price_source : "manual",
    priceListId: row.price_list_id,
    priceListName: row.price_list_name,
    customerPriceId: row.customer_price_id ?? null,
    totalAgorot: Number(row.total_agorot),
    bundleDisplay: isBundleDisplay(row.bundle_display) ? row.bundle_display : null,
    bundleParts: parseBundleItems(row.bundle_items),
    recipientId: row.recipient_contact_id ?? null,
    recipientName: row.recipient_name ?? null,
    alternative: row.alternative ?? null,
  };
}

/** One quote the caller reads, or null. */
export async function readQuote(supabase: Client, orgId: string, quoteId: string): Promise<Quote | null> {
  const row = must(await supabase.from("quotes").select(QUOTE_COLUMNS).eq("organization_id", orgId).eq("id", quoteId).maybeSingle(), "quote");
  return row ? toQuote(row as QuoteDbRow) : null;
}

export async function getQuote(orgId: string, quoteId: string): Promise<Quote | null> {
  return readQuote(await createClient(), orgId, quoteId);
}

/** The lines of a quote in order (at most 200, app.quote_lines_check). */
export async function readQuoteLines(supabase: Client, orgId: string, quoteId: string): Promise<QuoteLine[]> {
  const rows = must(
    await supabase.from("quote_lines").select(LINE_COLUMNS).eq("organization_id", orgId).eq("quote_id", quoteId).order("position").order("created_at").order("id"),
    "quote lines",
  );
  // PRD-09: a bundle line saved before bundles reads as one line
  return withBundleDefaults(
    supabase,
    orgId,
    rows.map((row) => toLine(row as LineDbRow)),
  );
}

export async function listQuoteLines(orgId: string, quoteId: string): Promise<QuoteLine[]> {
  return readQuoteLines(await createClient(), orgId, quoteId);
}

/**
 * QUO-12 (owner, 19 October 2026): the products on these lines that are no longer offered (switched off or archived). A
 * version keeps such a line as it is; the quote screen marks it "המוצר בארכיון".
 */
export async function listArchivedLineProducts(orgId: string, lines: Pick<QuoteLine, "productId">[]): Promise<string[]> {
  const ids = [...new Set(lines.map((line) => line.productId).filter((id): id is string => id !== null))];
  if (ids.length === 0) return [];
  const supabase = await createClient();
  const rows = must(
    await supabase.from("products").select("id, is_active, archived_at").eq("organization_id", orgId).in("id", ids),
    "products of quote lines",
  );
  return rows.filter((row) => !row.is_active || row.archived_at !== null).map((row) => row.id);
}

/**
 * QUO-15 (owner, 19 October 2026): the item lines a copy left out, read again from the quote copied from with the user's
 * session, in that quote's order; ids that are not its item lines are ignored.
 */
export async function listCopySkippedLines(orgId: string, sourceId: string, ids: string[]): Promise<QuoteLine[]> {
  if (ids.length === 0) return [];
  const lines = await readQuoteLines(await createClient(), orgId, sourceId);
  return lines.filter((line) => line.kind === "item" && ids.includes(line.id));
}

export type QuoteSummary = Pick<Quote, "id" | "title" | "status" | "quoteDate" | "validUntil" | "totalAgorot" | "createdAt" | "numberDisplay">;

/** QUO-01: the quotes of a deal or a contact, newest first (the card on the record). QUO-16: and of a company. */
export async function listRecordQuotes(orgId: string, subject: { kind: "deal" | "contact" | "company"; id: string }): Promise<QuoteSummary[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("quotes")
      .select("id, title, status, quote_date, valid_until, total_agorot, created_at, number_display")
      .eq("organization_id", orgId)
      .eq(subject.kind === "deal" ? "deal_id" : subject.kind === "contact" ? "contact_id" : "company_id", subject.id)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(50),
    "quotes",
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    status: isQuoteStatus(row.status) ? row.status : "draft",
    quoteDate: row.quote_date,
    validUntil: row.valid_until,
    totalAgorot: Number(row.total_agorot),
    createdAt: row.created_at,
    numberDisplay: row.number_display,
  }));
}

export type DetachedQuote = QuoteSummary & { customerName: string | null; sentAt: string | null; customerDeletedAt: string };

/**
 * QUO-07: kept quotes whose customer was deleted (the deal and contact are both gone), newest deletion first,
 * one page at a time. Read with the user's session: the select policy shows them to owners, admins and managers by role (QUO-07, owner 18 October 2026).
 */
export async function listDetachedQuotes(orgId: string, page: number): Promise<{ quotes: DetachedQuote[]; hasMore: boolean }> {
  const supabase = await createClient();
  const from = (page - 1) * PAGE_SIZE;
  const rows = must(
    await supabase
      .from("quotes")
      .select("id, title, status, quote_date, valid_until, total_agorot, created_at, number_display, customer_name, sent_at, customer_deleted_at")
      .eq("organization_id", orgId)
      .not("customer_deleted_at", "is", null)
      .order("customer_deleted_at", { ascending: false })
      .order("id")
      .range(from, from + PAGE_SIZE),
    "quotes",
  );
  return {
    hasMore: rows.length > PAGE_SIZE,
    quotes: rows.slice(0, PAGE_SIZE).map((row) => ({
      id: row.id,
      title: row.title,
      status: isQuoteStatus(row.status) ? row.status : "sent",
      quoteDate: row.quote_date,
      validUntil: row.valid_until,
      totalAgorot: Number(row.total_agorot),
      createdAt: row.created_at,
      numberDisplay: row.number_display,
      customerName: row.customer_name,
      sentAt: row.sent_at,
      customerDeletedAt: row.customer_deleted_at as string,
    })),
  };
}

/**
 * What the prices of a quote's lines depend on: its day, the VAT of that day (none with a no-VAT
 * reason), the rate that carries a product's price between the modes (the business's real rate, so a
 * price typed including VAT becomes its net on a no-VAT quote), the quote's mode, and the customer's
 * price list (PL-03 order: the contact's own list, its company's, the quote's company's).
 */
export type QuotePricing = {
  day: string;
  vat: DocumentVat;
  // the business's rate for the day: 0 = no VAT, null = status not set (before the quote's own reason)
  businessRateBp: number | null;
  rateBp: number;
  includesVat: boolean;
  list: Omit<NamedPriceList, "lines"> | null;
};

export async function readQuotePricing(supabase: Client, orgId: string, quote: Quote): Promise<QuotePricing> {
  const day = quote.quoteDate;
  const [settings, rateRows, list] = await Promise.all([
    supabase.from("org_document_settings").select("vat_status, other_charges_vat").eq("organization_id", orgId).maybeSingle(),
    supabase.from("vat_rates").select("effective_from, rate_bp").is("cancelled_at", null).order("effective_from"),
    customerPriceList(supabase, orgId, { contactId: quote.contactId, companyId: quote.companyId }, day),
  ]);
  const row = must(settings, "org document settings");
  const rates: VatRate[] = must(rateRows, "vat rates").map((r) => ({ effectiveFrom: r.effective_from, rateBp: r.rate_bp }));
  const status = isVatStatus(row?.vat_status) ? row.vat_status : null;
  const businessVat = documentVat(chargesVat(status, row?.other_charges_vat ?? null), rates, day);
  const vat: DocumentVat = quote.noVatReason ? { kind: "none" } : businessVat;
  return {
    day,
    vat,
    businessRateBp: businessVat.kind === "rate" ? businessVat.rateBp : businessVat.kind === "none" ? 0 : null,
    rateBp: conversionRateBp(businessVat, rates, day),
    includesVat: quote.pricesIncludeVat,
    list,
  };
}

export async function getQuotePricing(orgId: string, quote: Quote): Promise<QuotePricing> {
  return readQuotePricing(await createClient(), orgId, quote);
}

/** The names on the quote's customer side (read with the user's session; a hidden one is null). */
export async function getQuoteParties(orgId: string, quote: Quote): Promise<{ deal: string | null; contact: string | null; company: string | null }> {
  const supabase = await createClient();
  const [deal, contact, company] = await Promise.all([
    quote.dealId ? supabase.from("deals").select("name").eq("organization_id", orgId).eq("id", quote.dealId).maybeSingle() : null,
    quote.contactId ? supabase.from("contacts").select("full_name").eq("organization_id", orgId).eq("id", quote.contactId).maybeSingle() : null,
    quote.companyId ? supabase.from("companies").select("name").eq("organization_id", orgId).eq("id", quote.companyId).maybeSingle() : null,
  ]);
  return {
    deal: deal ? (must(deal, "deal")?.name ?? null) : null,
    contact: contact ? (must(contact, "contact")?.full_name ?? null) : null,
    company: company ? (must(company, "company")?.name ?? null) : null,
  };
}

export type QuoteCustomerNow = {
  // the customer's name by quote_send's rule as it reads today (null = cannot tell: a part is hidden or missing)
  name: string | null;
  // where the WhatsApp and email buttons send to: the quote's contact, when the user reads it
  email: string | null;
  phoneE164: string | null;
  // the person the greeting names
  contactName: string | null;
  // CON-10: the contact's preferred channel (phone|whatsapp|email|sms), which orders the send buttons
  preferredChannel: string | null;
};

/**
 * QUO-07 point 9 and QUO-08 (owner, 18 October 2026): the customer as they read now, with the user's session. A part the
 * user may not read counts as hidden, so the name is null rather than built from what they could not see.
 */
export async function getQuoteCustomerNow(orgId: string, quote: Quote): Promise<QuoteCustomerNow> {
  const supabase = await createClient();
  const [contactRead, companyRead] = await Promise.all([
    quote.contactId
      ? supabase.from("contacts").select("full_name, billing_name, company_id, email, phone_e164, preferred_channel").eq("organization_id", orgId).eq("id", quote.contactId).maybeSingle()
      : null,
    quote.companyId ? supabase.from("companies").select("name").eq("organization_id", orgId).eq("id", quote.companyId).maybeSingle() : null,
  ]);
  const contact = contactRead ? must(contactRead, "quote contact") : null;
  const company = companyRead ? must(companyRead, "quote company") : null;
  const contactCompanyRead = contact?.company_id
    ? await supabase.from("companies").select("name, billing_name").eq("organization_id", orgId).eq("id", contact.company_id).maybeSingle()
    : null;
  const contactCompany = contactCompanyRead ? must(contactCompanyRead, "quote contact company") : null;
  const name = quoteCustomerName({
    // a link the quote holds but the user cannot read is hidden; no link is none
    contact: quote.contactId ? (contact ? { fullName: contact.full_name, billingName: contact.billing_name, companyId: contact.company_id } : "hidden") : null,
    contactCompany: contact?.company_id ? (contactCompany ? { name: contactCompany.name, billingName: contactCompany.billing_name } : "hidden") : null,
    company: quote.companyId ? (company ? { name: company.name } : "hidden") : null,
  });
  return {
    name,
    email: contact?.email ?? null,
    phoneE164: contact?.phone_e164 ?? null,
    contactName: contact?.full_name ?? null,
    preferredChannel: contact?.preferred_channel ?? null,
  };
}

export type QuoteVersionRef = { id: string; numberDisplay: string | null; status: QuoteStatus };

/**
 * QUO-12: the versions next to a quote, read with the user's session: the one it replaces and its newer version (at most
 * one each; a quote on the same deal or contact, so whoever reads this quote reads them too).
 */
export async function getQuoteVersions(orgId: string, quote: Quote): Promise<{ previous: QuoteVersionRef | null; newer: QuoteVersionRef | null }> {
  const supabase = await createClient();
  const [previous, newer] = await Promise.all([
    quote.previousId
      ? supabase.from("quotes").select("id, number_display, status").eq("organization_id", orgId).eq("id", quote.previousId).maybeSingle()
      : null,
    supabase.from("quotes").select("id, number_display, status").eq("organization_id", orgId).eq("previous_id", quote.id).maybeSingle(),
  ]);
  const ref = (row: { id: string; number_display: string | null; status: string } | null): QuoteVersionRef | null =>
    row ? { id: row.id, numberDisplay: row.number_display, status: isQuoteStatus(row.status) ? row.status : "draft" } : null;
  return { previous: previous ? ref(must(previous, "previous version")) : null, newer: ref(must(newer, "newer version")) };
}

export type QuoteAddendumRef = { id: string; numberDisplay: string | null; title: string; status: QuoteStatus; totalAgorot: number };

/**
 * GAP-10: the accepted quote this one adds to, and the addenda of this quote (every status, oldest first), read with the
 * user's session: they sit on the same deal or contact, so whoever reads this quote reads them too.
 */
export async function getQuoteAddenda(orgId: string, quote: Quote): Promise<{ original: QuoteAddendumRef | null; addenda: QuoteAddendumRef[] }> {
  const supabase = await createClient();
  const columns = "id, number_display, title, status, total_agorot";
  const [original, addenda] = await Promise.all([
    quote.addendumOf ? supabase.from("quotes").select(columns).eq("organization_id", orgId).eq("id", quote.addendumOf).maybeSingle() : null,
    quote.addendumOf
      ? null
      : supabase
          .from("quotes")
          .select(`${columns}, previous_id, sent_at`)
          .eq("organization_id", orgId)
          .eq("addendum_of", quote.id)
          .order("created_at")
          .order("id"),
  ]);
  const ref = (row: { id: string; number_display: string | null; title: string; status: string; total_agorot: number }): QuoteAddendumRef => ({
    id: row.id,
    numberDisplay: row.number_display,
    title: row.title,
    status: isQuoteStatus(row.status) ? row.status : "draft",
    totalAgorot: row.total_agorot,
  });
  const originalRow = original ? must(original, "addendum original") : null;
  // each addendum chain once: a version superseded by a sent newer version is left out (the QUO-17 rule); drafts stay
  return { original: originalRow ? ref(originalRow) : null, addenda: withoutSuperseded(addenda ? must(addenda, "addenda") : []).map(ref) };
}

export type QuoteLinkStatus = { active: boolean; createdAt: string | null };

/**
 * QUO-08: whether a sent quote has a working customer link, for those who manage it (public.quote_link_status;
 * the hash never leaves the database). Null for anyone else.
 */
export async function getQuoteLinkStatus(orgId: string, quoteId: string): Promise<QuoteLinkStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("quote_link_status", { p_org: orgId, p_quote: quoteId });
  if (error) {
    // not someone who manages the quote, or the plan has no quotes: no link card
    if (error.code === "42501" || error.code === "P0001") return null;
    throw new Error(`quote_link_status failed: ${errorCode(error)}`);
  }
  const value = data as { active?: unknown; created_at?: unknown } | null;
  return { active: value?.active === true, createdAt: typeof value?.created_at === "string" ? value.created_at : null };
}

// GAP-09: the quote's payment schedule, in order (RLS: whoever reads the quote)
export async function listQuoteSchedule(orgId: string, quoteId: string): Promise<ScheduleStep[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("quote_payment_steps")
      .select("id, position, name, percent_bp, due_date, milestone")
      .eq("organization_id", orgId)
      .eq("quote_id", quoteId)
      .order("position")
      .order("id"),
    "quote payment schedule",
  );
  return rows.map((row) => ({ id: row.id, position: row.position, name: row.name, percentBp: row.percent_bp, dueDate: row.due_date, milestone: row.milestone }));
}

// QUO-16 ---------------------------------------------------------------------

export type QuoteListFilters = {
  status: QuoteStatus | null;
  ownerId: string | null;
  // quote dates, inclusive (YYYY-MM-DD)
  from: string | null;
  to: string | null;
  page: number;
  // LST-09: the table's sort (default: quote date, newest first)
  sort?: Sort<QuoteSortKey>;
  // LST-05: the advanced filter as one PostgREST logic tree (prepareListFilter), or null
  filter?: string | null;
  // LST-08: only these quotes (the rows picked in the list); the other filters are then ignored
  ids?: string[];
  // LST-08: an export reads the list in larger chunks instead of a page
  chunk?: { from: number; size: number };
};

export type QuoteListItem = QuoteSummary & {
  ownerId: string | null;
  sentAt: string | null;
  // the customer as the quote names it once sent, else the contact's name, else the deal's
  customer: string | null;
  dealId: string | null;
  contactId: string | null;
};

/**
 * QUO-16: the business's quotes, filtered by status, owner and quote date; one page at a time (LST-09: sorted by any
 * column, the advanced filter, picked rows, export chunks). Read with the user's session: the quotes RLS shows only the
 * quotes of deals and contacts they read.
 */
export async function listQuotes(
  orgId: string,
  filters: QuoteListFilters,
): Promise<{ quotes: QuoteListItem[]; hasMore: boolean; sort: Sort<QuoteSortKey>; ownerSortBlocked: boolean; ownerSortFellBack: boolean }> {
  const supabase = await createClient();
  const size = filters.chunk?.size ?? PAGE_SIZE;
  const offset = filters.chunk?.from ?? (filters.page - 1) * PAGE_SIZE;
  // the list with its filters; built twice: the page, and the owner-sort probe (OPS-09)
  const filtered = () => {
    let query = supabase
      .from("quotes")
      .select("id, title, status, quote_date, valid_until, total_agorot, created_at, number_display, owner_id, sent_at, customer_name, deal_id, contact_id")
      .eq("organization_id", orgId);
    if (filters.ids) {
      query = query.in("id", filters.ids);
    } else {
      if (filters.status) query = query.eq("status", filters.status);
      if (filters.ownerId) query = query.eq("owner_id", filters.ownerId);
      if (filters.from) query = query.gte("quote_date", filters.from);
      if (filters.to) query = query.lte("quote_date", filters.to);
      if (filters.filter) query = query.or(filters.filter);
    }
    return query;
  };
  // OPS-09: the owner sort only while the filtered list is small enough
  const guarded = await withOwnerSortGuard(
    filters.sort ?? QUOTE_DEFAULT_SORT,
    QUOTE_DEFAULT_SORT,
    filters.ids || filters.chunk ? null : () => filtered().order("id").range(OWNER_SORT_MAX_ROWS, OWNER_SORT_MAX_ROWS),
    async (sort) =>
      await filtered()
        .order(QUOTE_SORT_COLUMNS[sort.key], { ascending: sort.ascending, nullsFirst: false })
        .order("created_at", { ascending: false })
        .order("id")
        .range(offset, offset + size),
  );
  const rows = must(guarded.result, "quotes list");
  const page = rows.slice(0, size);
  // the names of the deals and contacts on this page, read separately (RLS: only those the user reads)
  const contactIds = [...new Set(page.flatMap((row) => (row.contact_id && !row.customer_name ? [row.contact_id] : [])))];
  const dealIds = [...new Set(page.flatMap((row) => (row.deal_id && !row.customer_name ? [row.deal_id] : [])))];
  const [contacts, deals] = await Promise.all([
    contactIds.length > 0 ? readAllPagesByIds(contactIds, async (slice, from, to) =>
          must(await supabase.from("contacts").select("id, full_name").eq("organization_id", orgId).in("id", slice).order("id").range(from, to), "quote contacts"),
        ) : [],
    dealIds.length > 0 ? readAllPagesByIds(dealIds, async (slice, from, to) =>
          must(await supabase.from("deals").select("id, name").eq("organization_id", orgId).in("id", slice).order("id").range(from, to), "quote deals"),
        ) : [],
  ]);
  const contactNames = new Map(contacts.map((row) => [row.id, row.full_name]));
  const dealNames = new Map(deals.map((row) => [row.id, row.name]));
  return {
    hasMore: rows.length > size,
    sort: guarded.sort,
    ownerSortBlocked: guarded.ownerSortBlocked,
    ownerSortFellBack: guarded.ownerSortFellBack,
    quotes: page.map((row) => ({
      id: row.id,
      title: row.title,
      status: isQuoteStatus(row.status) ? row.status : "draft",
      quoteDate: row.quote_date,
      validUntil: row.valid_until,
      totalAgorot: Number(row.total_agorot),
      createdAt: row.created_at,
      numberDisplay: row.number_display,
      ownerId: row.owner_id,
      sentAt: row.sent_at,
      dealId: row.deal_id,
      contactId: row.contact_id,
      // the rule of public.sort_customer(quotes): the kept name, else the contact's, else the deal's
      customer: row.customer_name ?? (row.contact_id ? contactNames.get(row.contact_id) : undefined) ?? (row.deal_id ? dealNames.get(row.deal_id) : undefined) ?? null,
    })),
  };
}

// QUO-09: the customer's answer and its evidence. Owners/admins only (RLS of quote_decisions; owner, 18 October 2026).
export type QuoteDecision = {
  decision: "accepted" | "rejected";
  decidedAt: string;
  signerName: string | null;
  signerIdNumber: string | null;
  signatureKind: "drawn" | "typed" | null;
  signatureImage: string | null;
  wordingVersion: string | null;
  contentSha256: string;
  ip: string | null;
  userAgent: string | null;
  declineReason: string | null;
  erasedAt: string | null;
  // QUO-08: an acceptance made with the customer's choice of optional lines (null before it): how many were ticked, the
  // fingerprint of that choice, and the total as sent and as accepted (with VAT)
  // (absent on an order's decision, which shares this shape)
  optionalChosen?: number | null;
  choiceSha256?: string | null;
  sentTotalAgorot?: number | null;
  acceptedTotalAgorot?: number | null;
  // SGN-07: accepted face to face on a rep's device (absent on an order's decision)
  inPerson?: boolean;
};

export async function getQuoteDecision(orgId: string, quoteId: string): Promise<QuoteDecision | null> {
  const supabase = await createClient();
  const row = must(
    await supabase
      .from("quote_decisions")
      .select(
        "decision, decided_at, signer_name, signer_id_number, signature_kind, signature_image, wording_version, content_sha256, ip, user_agent, decline_reason, erased_at, optional_line_ids, choice_sha256, sent_total_agorot, accepted_total_agorot, in_person",
      )
      .eq("organization_id", orgId)
      .eq("quote_id", quoteId)
      .maybeSingle(),
    "quote decision",
  );
  if (!row || (row.decision !== "accepted" && row.decision !== "rejected")) return null;
  return {
    decision: row.decision,
    decidedAt: row.decided_at,
    signerName: row.signer_name,
    signerIdNumber: row.signer_id_number,
    signatureKind: row.signature_kind === "drawn" || row.signature_kind === "typed" ? row.signature_kind : null,
    signatureImage: row.signature_image,
    wordingVersion: row.wording_version,
    contentSha256: row.content_sha256,
    ip: row.ip,
    userAgent: row.user_agent,
    declineReason: row.decline_reason,
    erasedAt: row.erased_at,
    optionalChosen: row.optional_line_ids ? row.optional_line_ids.length : null,
    choiceSha256: row.choice_sha256,
    sentTotalAgorot: row.sent_total_agorot === null ? null : Number(row.sent_total_agorot),
    acceptedTotalAgorot: row.accepted_total_agorot === null ? null : Number(row.accepted_total_agorot),
    inPerson: row.in_person === true,
  };
}

/** QUO-10: when the customer opened the quote (null when never, or when the caller may not read the quote). */
export async function getQuoteViews(orgId: string, quoteId: string): Promise<QuoteViews | null> {
  const supabase = await createClient();
  const row = must(
    await supabase
      .from("quote_views")
      .select("first_viewed_at, last_viewed_at, view_count")
      .eq("organization_id", orgId)
      .eq("quote_id", quoteId)
      .maybeSingle(),
    "quote views",
  );
  return row ? { firstViewedAt: row.first_viewed_at, lastViewedAt: row.last_viewed_at, count: row.view_count } : null;
}

/**
 * QUO-09 (owner, 2 November 2026, answer (37) ב): when the customer accepted the quote, for staff who do not read
 * quote_decisions (owners and admins only). The source is QUO-16's `quote_accepted` timeline entry, written when the status
 * moved to accepted on the quote's deal and its contact; it is read with the user's session, so whoever reads that record
 * reads it. The deal is asked first; when it gives nothing (unreadable, or no entry there) the contact is asked. Each lookup
 * goes through the record's column (an index condition under RLS), the metadata kept as a filter only (020695).
 * Null when there is no such entry the user reads (a quote with neither deal nor contact, unreadable records).
 */
export async function getQuoteAcceptedAt(orgId: string, quote: Pick<Quote, "id" | "dealId" | "contactId">): Promise<string | null> {
  const supabase = await createClient();
  const on = async (column: "deal_id" | "contact_id", id: string): Promise<string | null> => {
    const rows = must(
      await supabase
        .from("activities")
        .select("created_at")
        .eq("organization_id", orgId)
        .eq(column, id)
        .eq("type", "system")
        .contains("metadata", { kind: "quote_accepted", quote_id: quote.id })
        .order("created_at", { ascending: false })
        .limit(1),
      "quote accepted entry",
    );
    return rows[0]?.created_at ?? null;
  };
  const fromDeal = quote.dealId ? await on("deal_id", quote.dealId) : null;
  if (fromDeal) return fromDeal;
  return quote.contactId ? on("contact_id", quote.contactId) : null;
}

/** QUO-13: what an accepted quote does to its deal; no row = 'ask'. Every member reads the setting. */
export async function getQuoteAcceptDeal(orgId: string): Promise<QuoteAcceptDeal> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_document_settings").select("quote_accept_deal").eq("organization_id", orgId).maybeSingle(),
    "quote accept deal",
  );
  return quoteAcceptDealOf(row?.quote_accept_deal);
}

/** QUO-13: whether the quote's deal is still open and out of the bin (null deal or unreadable = false). */
export async function getDealOpen(orgId: string, dealId: string | null): Promise<boolean> {
  if (!dealId) return false;
  const supabase = await createClient();
  const row = must(
    await supabase.from("deals").select("status, deleted_at").eq("organization_id", orgId).eq("id", dealId).maybeSingle(),
    "quote deal state",
  );
  return row !== null && row.status === "open" && row.deleted_at === null;
}

/** QUO-13: a quote's number for the deal's amount mark; undefined when the caller may not read the quote. */
export async function getQuoteNumberDisplay(orgId: string, quoteId: string): Promise<string | null | undefined> {
  const supabase = await createClient();
  const row = must(await supabase.from("quotes").select("number_display").eq("organization_id", orgId).eq("id", quoteId).maybeSingle(), "quote number");
  return row ? row.number_display : undefined;
}

/** DLI-05: how many product lines a deal has (read with the user's session; a deal they cannot read has none). */
export async function countDealLines(orgId: string, dealId: string): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase.from("deal_lines").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("deal_id", dealId);
  if (error) throw new DbReadError("deal_lines", error);
  return count ?? 0;
}
