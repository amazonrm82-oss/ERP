import "server-only";

import { FILES_BUCKET } from "@/features/files/types";
import { cardForExport, paidCardForExport } from "@/features/punch-cards/export";
import { getUserNames } from "@/features/shell/queries";
import { readAllPages } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { countRows, personLinkFilter, uniqueIds, withoutOthersPrivate, type PersonIds, type PersonKind, type Row, type StoredFile } from "./build";
import { errorCode } from "@/lib/db-read";

// privacy requests: the current link only; the records they were once linked to (former_*_ids) may be someone else's
const PRIVACY_REQUEST_COLUMNS =
  "id, request_type, requester_name, contact_kind, contact_value, details, status, received_at, target_date, verify_method, verify_note, verified_at, verified_by, refusal_reason, lead_id, contact_id, closed_at, closed_by, erased_at, updated_by, created_at, updated_at";
// consents: the address hash is never selectable; form inquiries: no IP hash or browser
const CONSENT_COLUMNS =
  "id, seq, lead_id, contact_id, subject_type, subject_id, channel, state, source, wording, method, copied_from, lift_method, lift_note, recorded_by, created_at";
const SUBMISSION_COLUMNS = "id, form_id, form_name, status, lead_id, payload, created_at";
// RVW-214: the saved card of an automatic charge (SUB-07): whether it is on and the card for display only, never staff fields
const RECURRING_CHARGE_METHOD_COLUMNS = "id, billing_id, enabled, card_last4, card_exp_month, card_exp_year, card_saved_at, created_at";
const FILE_COLUMNS =
  "id, name, mime_type, size_bytes, lead_id, contact_id, deal_id, activity_id, previous_id, accounting_document_id, payment_id, quote_id, order_id, project_id, expense_id, uploaded_by, created_at, storage_path";

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type PersonExport = {
  data: Row;
  rows: number;
  // read later, one at a time, while the ZIP streams
  files: StoredFile[];
};

class ReadError extends Error {}

// SGN-02: every column a client may select (column grants: never the server-only `people`)
const SIGNATURE_DOCUMENT_COLUMNS =
  "id, organization_id, lead_id, contact_id, company_id, deal_id, template_id, title, body, status, sent_by, sent_at, viewed_at, signed_at, cancelled_at, cancelled_by, expires_at, content_sha256, former_lead_id, former_contact_id, former_company_id, former_deal_id, customer_deleted_at, erased_at, text_erased_at, expired_at, valid_until, renewal_on, created_at, updated_at";

function check<T>(result: { data: T | null; error: { message: string; code?: string } | null }, what: string): T {
  if (result.error) throw new ReadError(`${what}: ${errorCode(result.error)}`);
  return (result.data ?? []) as T;
}

/** Every row of `table` in the business that matches `filter` (a PostgREST `or`), read with the user's session, by id. */
async function readLinked(supabase: Supabase, orgId: string, table: string, columns: string, filter: string | null, order = "id"): Promise<Row[]> {
  if (!filter) return [];
  const { rows } = await readAllPages<Row>(async (from, to) => {
    const { data, error } = await supabase
      .from(table as "activities")
      .select(columns)
      .eq("organization_id", orgId)
      .or(filter)
      .order(order as "id", { ascending: true })
      .range(from, to);
    if (error) throw new ReadError(`${table}: ${errorCode(error)}`);
    return data as unknown as Row[];
  });
  return rows;
}

/** Rows read twice (by two links) kept once, by id. */
function uniqueRows(rows: Row[]): Row[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = String(row.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function readByIds(supabase: Supabase, orgId: string, table: string, columns: string, column: string, ids: string[], order = "id"): Promise<Row[]> {
  if (!ids.length) return [];
  return readLinked(supabase, orgId, table, columns, `${column}.in.(${ids.join(",")})`, order);
}

/**
 * Everything the business holds about one lead or contact, read with the user's session (RLS decides what is in it),
 * or null when the record is not there for this user. The person is the record plus the records made from it by
 * conversion (a lead's contact and deal; a contact's leads), and the deals linked to the contact.
 */
export async function collectPerson(orgId: string, kind: PersonKind, id: string, userId: string): Promise<PersonExport | null> {
  const supabase = await createClient();

  // 1. the person's records
  let leads: Row[] = [];
  let contacts: Row[] = [];
  if (kind === "lead") {
    const lead = check(await supabase.from("leads").select("*").eq("organization_id", orgId).eq("id", id).maybeSingle(), "lead");
    if (!lead || Array.isArray(lead)) return null;
    leads = [lead as Row];
    const contactId = (lead as Row).converted_contact_id;
    if (typeof contactId === "string") {
      contacts = await readByIds(supabase, orgId, "contacts", "*", "id", [contactId]);
    }
  } else {
    const contact = check(await supabase.from("contacts").select("*").eq("organization_id", orgId).eq("id", id).maybeSingle(), "contact");
    if (!contact || Array.isArray(contact)) return null;
    contacts = [contact as Row];
  }
  const contactIds = uniqueIds(contacts.map((c) => c.id));
  // every lead converted into one of the contacts (the root lead included once)
  const converted = await readByIds(supabase, orgId, "leads", "*", "converted_contact_id", contactIds);
  const leadIds = uniqueIds([...leads.map((l) => l.id), ...converted.map((l) => l.id)]);
  leads = [...leads, ...converted.filter((l) => !leads.some((x) => x.id === l.id))];

  // 2. deals: the contact's own and the deals made by converting the leads. A deal the person is only a further
  // contact on is listed as a link (deal_contacts), without its timeline, which is about other people too.
  const dealContacts = await readByIds(supabase, orgId, "deal_contacts", "*", "contact_id", contactIds, "deal_id");
  const ownDeals = await readByIds(supabase, orgId, "deals", "id", "contact_id", contactIds);
  const dealIds = uniqueIds([...ownDeals.map((d) => d.id), ...leads.map((l) => l.converted_deal_id)]);
  const deals = await readByIds(supabase, orgId, "deals", "*", "id", dealIds);
  const ids: PersonIds = { lead: leadIds, contact: contactIds, deal: uniqueIds(deals.map((d) => d.id)) };
  const linked = personLinkFilter(ids);
  const personOnly = personLinkFilter({ ...ids, deal: [] });

  // 3. everything linked to them
  const [contactChannels, contactCompanies, allActivities, tasks, meetings, allFiles, consents, submissions] = await Promise.all([
    readByIds(supabase, orgId, "contact_channels", "*", "contact_id", contactIds),
    readByIds(supabase, orgId, "contact_companies", "*", "contact_id", contactIds),
    readLinked(supabase, orgId, "activities", "*", linked),
    readLinked(supabase, orgId, "tasks", "*", linked),
    readLinked(supabase, orgId, "meetings", "*", linked),
    readLinked(supabase, orgId, "files", FILE_COLUMNS, linked),
    readLinked(supabase, orgId, "consents", CONSENT_COLUMNS, personOnly),
    readByIds(supabase, orgId, "form_submissions", SUBMISSION_COLUMNS, "lead_id", leadIds),
  ]);
  // someone else's private note and its files stay out, even for an admin who may read them on screen
  const { activities, files } = withoutOthersPrivate(allActivities, allFiles, userId);
  const relationFilter = [
    contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null,
    contactIds.length ? `related_contact_id.in.(${contactIds.join(",")})` : null,
    leadIds.length ? `lead_id.in.(${leadIds.join(",")})` : null,
  ]
    .filter(Boolean)
    .join(",");
  const relations = await readLinked(supabase, orgId, "contact_relations", "*", relationFilter || null);
  // RET-03: the person's recommendation scores (score and day only)
  const npsResponses = await readByIds(supabase, orgId, "nps_responses", "*", "contact_id", contactIds);
  // RET-03 follow-up (owner (976) ב): the comments the person wrote on the survey page, kept apart from the scores
  const npsComments = await readByIds(
    supabase,
    orgId,
    "nps_response_comments",
    "*",
    "response_id",
    npsResponses.map((r) => String(r.id)),
  );
  // RET-04: the person's referral codes
  const referralLinks = await readByIds(supabase, orgId, "referral_links", "*", "contact_id", contactIds);
  // CAL-16: the days the person asked to wait for on a booking page
  const bookingWaitlist = await readLinked(supabase, orgId, "booking_waitlist_entries", "*", personOnly);
  // PKG-05: the classes the person was enrolled on
  const classEnrollments = await readLinked(supabase, orgId, "class_enrollments", "*", personOnly);
  // PKG-04: what the cancellation policy did to the person's meetings (the staff's waive reason left out)
  const policyEvents = await readLinked(
    supabase,
    orgId,
    "meeting_policy_events",
    "id, meeting_id, enrollment_id, kind, action, contact_id, lead_id, fee_agorot, currency, deposit_kept, note, waived_at, ended_at, created_at",
    personOnly,
  );
  const quoteFilter = [
    contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null,
    ids.deal.length ? `deal_id.in.(${ids.deal.join(",")})` : null,
  ]
    .filter(Boolean)
    .join(",");
  const quotes = await readLinked(supabase, orgId, "quotes", "*", quoteFilter || null);
  const quoteIds = uniqueIds(quotes.map((q) => q.id));
  // RVW-33: the customer's decision (signer, ID, signature, IP and browser, or the decline reason; owners and admins
  // read it, RLS), the views and the payment schedule of the person's quotes, and the static segments they are in
  const [quoteLines, quoteDecisions, quoteViews, quotePaymentSteps, segmentMembers] = await Promise.all([
    readByIds(supabase, orgId, "quote_lines", "*", "quote_id", quoteIds),
    readByIds(supabase, orgId, "quote_decisions", "*", "quote_id", quoteIds),
    readByIds(supabase, orgId, "quote_views", "*", "quote_id", quoteIds),
    readByIds(supabase, orgId, "quote_payment_steps", "*", "quote_id", quoteIds),
    readLinked(supabase, orgId, "segment_members", "*", personOnly),
  ]);
  // ORD-01: the person's orders (as the customer or the delivery contact, or on their deals) and their lines
  const orderFilter = [
    contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null,
    contactIds.length ? `delivery_contact_id.in.(${contactIds.join(",")})` : null,
    ids.deal.length ? `deal_id.in.(${ids.deal.join(",")})` : null,
  ]
    .filter(Boolean)
    .join(",");
  const orders = await readLinked(supabase, orgId, "orders", "*", orderFilter || null);
  // ORD-04: and their payment schedule
  const orderIds = uniqueIds(orders.map((o) => o.id));
  // ORD-05: and the customer's answers on them (owners and admins read them, RLS)
  const [orderLines, orderPaymentSteps, orderDecisions] = await Promise.all([
    readByIds(supabase, orgId, "order_lines", "*", "order_id", orderIds),
    readByIds(supabase, orgId, "order_payment_steps", "*", "order_id", orderIds),
    readByIds(supabase, orgId, "order_decisions", "*", "order_id", orderIds),
  ]);
  // DOC-01: the accounting documents recorded on the person's contacts and deals
  const documentFilter = [contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null, ids.deal.length ? `deal_id.in.(${ids.deal.join(",")})` : null]
    .filter(Boolean)
    .join(",");
  const accountingDocuments = await readLinked(supabase, orgId, "accounting_documents", "*", documentFilter || null);
  // PAY-01: the payments recorded on the person's contacts and deals
  const paymentFilter = [contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null, ids.deal.length ? `deal_id.in.(${ids.deal.join(",")})` : null]
    .filter(Boolean)
    .join(",");
  const payments = await readLinked(supabase, orgId, "payments", "*", paymentFilter || null);
  // and their files (a receipt or a confirmation), listed and stored like the records' files
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "payment_id", uniqueIds(payments.map((p) => p.id)))));
  // PAY-08: the refunds of those payments
  const paymentRefunds = await readByIds(supabase, orgId, "payment_refunds", "*", "payment_id", uniqueIds(payments.map((p) => p.id)));
  // LNK-02: the payment links made for the person (a free amount on a contact) and for their quotes, orders and documents
  const linkGroups = await Promise.all([
    readByIds(supabase, orgId, "payment_links", "*", "contact_id", contactIds),
    readByIds(supabase, orgId, "payment_links", "*", "quote_id", quoteIds),
    readByIds(supabase, orgId, "payment_links", "*", "order_id", uniqueIds(orders.map((o) => o.id))),
    readByIds(supabase, orgId, "payment_links", "*", "accounting_document_id", uniqueIds(accountingDocuments.map((d) => d.id))),
  ]);
  const paymentLinks = [...new Map(linkGroups.flat().map((l) => [l.id, l])).values()];
  // PKG-01: the person's punch cards with only what is theirs, and the cards they held before (src/features/punch-cards/export.ts)
  const zone = check(await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle(), "organization") as { timezone?: string } | null;
  const timeZone = zone?.timezone ?? "Asia/Jerusalem";
  const ownCards = await readByIds(supabase, orgId, "punch_cards", "*", "contact_id", contactIds);
  const heldBefore = contactIds.length
    ? await readLinked(supabase, orgId, "punch_cards", "*", `former_contact_ids.ov.{${contactIds.join(",")}}`)
    : [];
  // PKG-02: the entries used on them (each card keeps only those made within the person's holdings)
  const cardUses = await readByIds(supabase, orgId, "punch_card_uses", "*", "card_id", uniqueIds([...ownCards, ...heldBefore].map((c) => c.id)));
  const currentCards = ownCards.map((card) => cardForExport(card, cardUses, contactIds, timeZone));
  const punchCardUses = currentCards.flatMap((card) => (Array.isArray(card.uses) ? (card.uses as Row[]) : []));
  const punchCards = currentCards.map((card) => {
    const copy = { ...card };
    delete copy.uses;
    return copy;
  });
  // a card the person holds now and held before too (A to B to A) is listed once, as theirs now
  const formerPunchCards = heldBefore.filter((card) => !ownCards.some((own) => own.id === card.id)).map((card) => cardForExport(card, cardUses, contactIds, timeZone));
  // PKG-06: the cards the person paid for that another contact (the service recipient) holds: the purchase only
  const paidPunchCards = (await readByIds(supabase, orgId, "punch_cards", "*", "payer_contact_id", contactIds))
    .filter((card) => !ownCards.some((own) => own.id === card.id))
    .map(paidCardForExport);
  // COL-05: the "do not sell" holds set on the person's contacts
  const customerHolds = await readByIds(supabase, orgId, "customer_holds", "*", "contact_id", contactIds);
  // PL-04: the special prices set for the person (a company's prices are not about the person)
  const customerPrices = await readByIds(supabase, orgId, "customer_prices", "*", "contact_id", contactIds);
  // TKT-01: the support tickets opened for the person's contacts
  // TKT-02: and the ones a web form or a shared inbox opened for the person's leads
  const tickets = uniqueRows([
    ...(await readByIds(supabase, orgId, "tickets", "*", "contact_id", contactIds)),
    ...(await readByIds(supabase, orgId, "tickets", "*", "lead_id", leadIds)),
  ]);
  const ticketIds = uniqueIds(tickets.map((t) => t.id));
  // owner (938) ב: the replies logged on those tickets
  const ticketReplies = await readByIds(supabase, orgId, "ticket_replies", "*", "ticket_id", ticketIds);
  // TKT-05: the person's satisfaction scores on those tickets, and the comments kept apart from them
  const ticketSurveyResponses = await readByIds(supabase, orgId, "ticket_survey_responses", "*", "ticket_id", ticketIds);
  const ticketSurveyComments = await readByIds(
    supabase,
    orgId,
    "ticket_survey_comments",
    "*",
    "response_id",
    ticketSurveyResponses.map((r) => String(r.id)),
  );
  // EXP-01, owner (911) ב: the expenses paid to the person's contacts as a supplier (read under RLS: whoever sees costs),
  // and their receipts, stored like the records' files
  const expenses = await readByIds(supabase, orgId, "expenses", "*", "supplier_contact_id", contactIds);
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "expense_id", uniqueIds(expenses.map((e) => e.id)))));
  // SUB-01..05: the person's recurring billings (on one of their contacts), with their lines, cycles and history
  const recurringBillings = await readByIds(supabase, orgId, "recurring_billings", "*", "contact_id", contactIds);
  const billingIds = uniqueIds(recurringBillings.map((b) => b.id));
  const [recurringBillingLines, recurringBillingCycles, recurringBillingEvents, recurringChargeMethods] = await Promise.all([
    readByIds(supabase, orgId, "recurring_billing_lines", "*", "billing_id", billingIds),
    readByIds(supabase, orgId, "recurring_billing_cycles", "*", "billing_id", billingIds),
    readByIds(supabase, orgId, "recurring_billing_events", "*", "billing_id", billingIds),
    // RVW-214: SUB-07's saved card, for display only (the last 4 digits and the expiry; the card number is never kept)
    readByIds(supabase, orgId, "recurring_charge_methods", RECURRING_CHARGE_METHOD_COLUMNS, "billing_id", billingIds),
  ]);
  // and their files (the copy of the paper that was issued), listed and stored like the records' files
  const documentIds = uniqueIds(accountingDocuments.map((d) => d.id));
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "accounting_document_id", documentIds)));
  // QUO-06 / QUO-09 / ORD-05: the PDFs of the person's quotes and orders (the signed quote PDF is read by owners and admins, RLS)
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "quote_id", quoteIds)));
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "order_id", orderIds)));
  // the documents that are the person's own: on one of their contacts, or with no contact (a document on their deal
  // recorded on another contact is that contact's, and its lines and promises stay out)
  const ownDocumentIds = uniqueIds(accountingDocuments.filter((d) => d.contact_id == null || contactIds.includes(String(d.contact_id))).map((d) => d.id));
  // RVW-62: the lines of those documents (DOC-02, free text staff may have typed), the payment promises on the person
  // (COL-03, a contact's own) and on those documents, with their collection note, the person's privacy requests
  // (PRK-02, the record they are linked to now), the lines of the person's deals (DLI-01) and the steps of their tasks
  const promiseFilter = [contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null, ownDocumentIds.length ? `document_id.in.(${ownDocumentIds.join(",")})` : null]
    .filter(Boolean)
    .join(",");
  const [accountingDocumentLines, paymentPromises, privacyRequests, dealLines, taskChecklistItems, messages, whatsappMessages, emailMessages, libraryLinks, siteChatMessages] = await Promise.all([
    readByIds(supabase, orgId, "accounting_document_lines", "*", "document_id", ownDocumentIds),
    readLinked(supabase, orgId, "payment_promises", "*", promiseFilter || null),
    readLinked(supabase, orgId, "privacy_requests", PRIVACY_REQUEST_COLUMNS, personOnly),
    readByIds(supabase, orgId, "deal_lines", "*", "deal_id", ids.deal),
    readByIds(supabase, orgId, "task_checklist_items", "*", "task_id", uniqueIds(tasks.map((t) => t.id))),
    // MSG-03: the log of messages sent to or received from the person (codes, ids and times; no content is kept)
    readLinked(supabase, orgId, "messages", "*", personOnly),
    // WA-03 (747 א): the text of the person's WhatsApp messages
    readLinked(supabase, orgId, "whatsapp_messages", "*", personOnly),
    // CAP-14 / EML-04: the subject and text of the emails the person sent us
    readLinked(supabase, orgId, "email_messages", "*", personOnly),
    // LIB-02: the library items sent to the person by a tracked link, and when they opened them (never the token)
    readLinked(supabase, orgId, "library_links", "*", linked),
    // ECM-03: the text the person wrote in the business's site chat box
    readLinked(supabase, orgId, "site_chat_messages", "*", personOnly),
  ]);

  // PRJ-01 / PRJ-02 (review M5): the projects on the person's contacts or deals, and their timelines
  const projectFilter = [contactIds.length ? `contact_id.in.(${contactIds.join(",")})` : null, ids.deal.length ? `deal_id.in.(${ids.deal.join(",")})` : null]
    .filter(Boolean)
    .join(",");
  const projects = await readLinked(supabase, orgId, "projects", "*", projectFilter || null);
  const projectEvents = await readByIds(supabase, orgId, "project_events", "*", "project_id", uniqueIds(projects.map((p) => p.id)), "created_at");
  // FSM-01: the assets installed at the person's contacts or on their deals (the same filter as the projects)
  const assets = await readLinked(supabase, orgId, "assets", "*", projectFilter || null);
  // FSM-02: the service calls opened for the person's contacts or on their deals (the same filter)
  const serviceCalls = await readLinked(supabase, orgId, "service_calls", "*", projectFilter || null);
  // PRJ-02 owner (936) ב: and their own files, listed and stored like the records' files
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "project_id", uniqueIds(projects.map((p) => p.id)))));
  // FLD-13: the custom object records linked to the person's contacts or deals (the same filter as projects)
  const customObjectRecords = await readLinked(supabase, orgId, "custom_object_records", "*", projectFilter || null);

  // SGN-02: the documents sent to the person for signature (their filled text) from their leads, contacts and deals, and the
  // documents on other records (a company's, another deal's) that name them (`people`, review 1); the signatures on them
  // (owners and admins read those, RLS) and the signed PDFs, whose bytes the ZIP streams (owners and admins, RLS). The
  // server-only `people` list names other people too and is not selectable at all (column grants).
  const personIds = [...leadIds, ...contactIds];
  const naming = check(await supabase.rpc("signature_documents_naming", { p_org: orgId, p_ids: personIds }), "signature documents naming");
  const namingIds = Array.isArray(naming) ? naming.filter((id): id is string => typeof id === "string") : [];
  const signatureFilter = [linked, namingIds.length ? `id.in.(${namingIds.join(",")})` : null].filter(Boolean).join(",") || null;
  const signatureDocuments = await readLinked(supabase, orgId, "signature_documents", SIGNATURE_DOCUMENT_COLUMNS, signatureFilter);
  const signatureDocumentIds = uniqueIds(signatureDocuments.map((d) => d.id));
  const signatureSignatures = await readByIds(supabase, orgId, "signature_signatures", "*", "document_id", signatureDocumentIds);
  files.push(...(await readByIds(supabase, orgId, "files", FILE_COLUMNS, "signature_document_id", signatureDocumentIds)));

  // EML-06 (review M3): the open and click counts of the emails sent to the person from a record card (counts and times
  // only, never a token or a link), read through an owners/admins definer, 200 ids of each kind a call
  const emailTracking: Row[] = [];
  for (let i = 0; i < Math.max(leadIds.length, contactIds.length); i += 200) {
    const rows = check(
      await supabase.rpc("email_tracking_of_person", { p_org: orgId, p_lead_ids: leadIds.slice(i, i + 200), p_contact_ids: contactIds.slice(i, i + 200) }),
      "email tracking",
    );
    if (Array.isArray(rows)) emailTracking.push(...(rows.filter((r) => r && typeof r === "object") as Row[]));
  }

  // 4. names for the ids, so the file can be read without the system
  const companyIds = uniqueIds([...contacts.map((c) => c.company_id), ...contactCompanies.map((c) => c.company_id), ...deals.map((d) => d.company_id)]);
  const [companies, statuses, sources, stages, pipelines, fields, relationTypes, segments] = await Promise.all([
    readByIds(supabase, orgId, "companies", "id, name", "id", companyIds),
    readLinked(supabase, orgId, "lead_statuses", "id, name", "id.not.is.null"),
    readLinked(supabase, orgId, "lead_sources", "id, name", "id.not.is.null"),
    readLinked(supabase, orgId, "stages", "id, name, pipeline_id", "id.not.is.null"),
    readLinked(supabase, orgId, "pipelines", "id, name", "id.not.is.null"),
    readLinked(supabase, orgId, "field_definitions", "id, object_type, key, label", "id.not.is.null"),
    relations.length ? readLinked(supabase, orgId, "contact_relation_types", "id, name, reverse_name", "id.not.is.null") : Promise.resolve([]),
    readByIds(supabase, orgId, "segments", "id, name", "id", uniqueIds(segmentMembers.map((m) => m.segment_id))),
  ]);
  const userIds = [...leads, ...contacts, ...deals, ...activities, ...tasks, ...meetings, ...quotes, ...orders, ...paymentPromises, ...projects].flatMap((r) => [r.owner_id, r.created_by, r.updated_by]);
  userIds.push(...projectEvents.map((e) => e.actor_id));
  userIds.push(...signatureDocuments.flatMap((d) => [d.sent_by, d.cancelled_by]));
  const userNames = await getUserNames(
    uniqueIds([
      ...userIds,
      ...files.map((f) => f.uploaded_by),
      ...consents.map((c) => c.recorded_by),
      ...segmentMembers.map((m) => m.added_by),
      ...privacyRequests.flatMap((r) => [r.verified_by, r.closed_by, r.updated_by]),
      ...taskChecklistItems.flatMap((i) => [i.done_by, i.created_by]),
      ...accountingDocumentLines.map((l) => l.created_by),
    ]).filter((u): u is string => typeof u === "string"),
  );

  const sections = {
    people: { leads, contacts },
    deals,
    deal_contacts: dealContacts,
    contact_channels: contactChannels,
    contact_companies: contactCompanies,
    contact_relations: relations,
    activities,
    tasks,
    meetings,
    // the storage path is internal; the file itself is in the folder files
    files: files.map((f) => {
      const copy = { ...f };
      delete copy.storage_path;
      return copy;
    }),
    quotes,
    quote_lines: quoteLines,
    quote_decisions: quoteDecisions,
    quote_views: quoteViews,
    quote_payment_steps: quotePaymentSteps,
    orders,
    order_lines: orderLines,
    order_payment_steps: orderPaymentSteps,
    payments,
    payment_refunds: paymentRefunds,
    payment_links: paymentLinks,
    punch_cards: punchCards,
    punch_card_uses: punchCardUses,
    punch_cards_held_before: formerPunchCards,
    punch_cards_paid: paidPunchCards,
    customer_holds: customerHolds,
    customer_prices: customerPrices,
    tickets,
    ticket_replies: ticketReplies,
    ticket_survey_responses: ticketSurveyResponses,
    ticket_survey_comments: ticketSurveyComments,
    expenses,
    order_decisions: orderDecisions,
    accounting_documents: accountingDocuments,
    accounting_document_lines: accountingDocumentLines,
    payment_promises: paymentPromises,
    recurring_billings: recurringBillings,
    recurring_billing_lines: recurringBillingLines,
    recurring_billing_cycles: recurringBillingCycles,
    recurring_billing_events: recurringBillingEvents,
    recurring_charge_methods: recurringChargeMethods,
    privacy_requests: privacyRequests,
    deal_lines: dealLines,
    task_checklist_items: taskChecklistItems,
    messages,
    whatsapp_messages: whatsappMessages,
    email_messages: emailMessages,
    site_chat_messages: siteChatMessages,
    email_tracking: emailTracking,
    library_links: libraryLinks,
    projects,
    project_events: projectEvents,
    custom_object_records: customObjectRecords,
    assets,
    service_calls: serviceCalls,
    signature_documents: signatureDocuments,
    signature_signatures: signatureSignatures,
    segment_members: segmentMembers,
    consents,
    nps_responses: npsResponses,
    nps_response_comments: npsComments,
    referral_links: referralLinks,
    booking_waitlist_entries: bookingWaitlist,
    class_enrollments: classEnrollments,
    meeting_policy_events: policyEvents,
    form_submissions: submissions,
    lookups: {
      users: Object.fromEntries(userNames),
      companies: Object.fromEntries(companies.map((c) => [c.id, c.name])),
      lead_statuses: Object.fromEntries(statuses.map((s) => [s.id, s.name])),
      lead_sources: Object.fromEntries(sources.map((s) => [s.id, s.name])),
      pipelines: Object.fromEntries(pipelines.map((p) => [p.id, p.name])),
      stages: Object.fromEntries(stages.map((s) => [s.id, s.name])),
      segments: Object.fromEntries(segments.map((g) => [g.id, g.name])),
      relation_types: Object.fromEntries(relationTypes.map((t) => [t.id, { name: t.name, reverse_name: t.reverse_name }])),
      custom_fields: fields.map((f) => ({ object_type: f.object_type, key: f.key, label: f.label })),
    },
  };
  const rows = leads.length + contacts.length + countRows(sections);
  const data: Row = { kind, id, exported_at: new Date().toISOString(), ...sections };
  const stored: StoredFile[] = files.map((f) => ({ id: String(f.id), name: String(f.name), path: String(f.storage_path), declaredBytes: Number(f.size_bytes ?? 0) }));
  return { data, rows, files: stored };
}

/**
 * One stored file, read with the user's session (Storage follows the same rules); null when it cannot be read. The
 * client is made before the response starts, since the stream reads after the request handler has returned.
 */
export async function readStoredFile(supabase: Supabase, path: string): Promise<Uint8Array | null> {
  const { data: blob, error } = await supabase.storage.from(FILES_BUCKET).download(path);
  if (error || !blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

export { ReadError as PersonExportReadError };
