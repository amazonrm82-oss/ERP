// The pure part of the full export (SPEC 12.4): which tables go in, how a table
// becomes a CSV, and the readable names put next to ids. No database here, so
// the unit tests can check it; export.ts reads the rows and builds the ZIP.

import { OCCASIONS } from "@/features/calendar-days/holidays";
import { channelTypeLabel } from "@/features/contacts/channels";
import { dealContactRoleLabel } from "@/features/deal-contacts/roles";
import { WEEKDAYS_LONG } from "@/lib/calendar-grid";
import { csvText } from "@/lib/csv";
import type { Database, Json } from "@/lib/database.types";

type Tables = Database["public"]["Tables"];

type Row<K extends keyof Tables> = Tables[K]["Row"];

// A table whose rows carry organization_id and created_at can be exported: the
// read filters by the first and pages in created_at order, ties broken by the
// row's key. Most tables are keyed by id; a link table without one (team_members,
// deal_contacts) names its primary key columns instead.
type WithId = {
  [K in keyof Tables]: Row<K> extends { organization_id: string; id: string; created_at: string } ? K : never;
}[keyof Tables];
type WithoutId = {
  [K in keyof Tables]: Row<K> extends { organization_id: string; created_at: string } ? (Row<K> extends { id: string } ? never : K) : never;
}[keyof Tables];

export type ExportTableName = WithId | WithoutId;

export type ExportTable =
  | { table: WithId; file: string }
  | { [K in WithoutId]: { table: K; file: string; key: readonly [Extract<keyof Row<K>, string>, ...Extract<keyof Row<K>, string>[]] } }[WithoutId];

/** The columns that, after created_at, order a table's rows deterministically. */
export function exportKey(t: ExportTable): readonly string[] {
  return "key" in t ? t.key : ["id"];
}

// Everything a customer owns, one CSV per table. Raw columns (ids included, so
// files can be joined), plus readable names next to the ids that need them.
// Every table here has organization_id, created_at and a key (the read orders by them).
export const EXPORT_TABLES: ReadonlyArray<ExportTable> = [
  { table: "leads", file: "leads.csv" },
  { table: "contacts", file: "contacts.csv" },
  { table: "contact_channels", file: "contact_channels.csv" },
  // CON-05: every company of a contact, with the role there; is_primary = the contact's company_id
  { table: "contact_companies", file: "contact_companies.csv" },
  // CON-06: relations between contacts, and the business's types of relation
  { table: "contact_relations", file: "contact_relations.csv" },
  { table: "contact_relation_types", file: "contact_relation_types.csv" },
  // CNS-01: the consent history of leads and contacts (rows of purged records are not readable, so not exported)
  { table: "consents", file: "consents.csv" },
  { table: "companies", file: "companies.csv" },
  { table: "deals", file: "deals.csv" },
  { table: "deal_contacts", file: "deal_contacts.csv", key: ["deal_id", "contact_id"] },
  // CON-03 follow-up
  { table: "deal_contact_roles", file: "deal_contact_roles.csv" },
  { table: "tasks", file: "tasks.csv" },
  { table: "activities", file: "activities.csv" },
  // TASK-08: the business's names of activity and task types (activity_type_id on activities and tasks)
  { table: "activity_types", file: "activity_types.csv" },
  { table: "meetings", file: "meetings.csv" },
  { table: "meeting_participants", file: "meeting_participants.csv" },
  // CAL-08
  { table: "meeting_types", file: "meeting_types.csv" },
  // CAL-17: the rooms and equipment, and which meeting holds which
  { table: "calendar_resources", file: "calendar_resources.csv" },
  { table: "meeting_resources", file: "meeting_resources.csv" },
  // CAL-10: the booking pages (token = the page's link: /f/book/<token>)
  { table: "booking_pages", file: "booking_pages.csv" },
  // CAL-15 (owner (614) ב): managers who took themselves out of team booking pages
  { table: "booking_team_optouts", file: "booking_team_optouts.csv" },
  // SEG-01
  { table: "segments", file: "segments.csv" },
  { table: "segment_members", file: "segment_members.csv" },
  // CMP-01: the campaigns and their recipients (ids, states and codes)
  { table: "campaigns", file: "campaigns.csv" },
  { table: "campaign_recipients", file: "campaign_recipients.csv" },
  // CMP-04: the sequences and their enrollments (ids, states and codes)
  { table: "sequences", file: "sequences.csv" },
  { table: "sequence_enrollments", file: "sequence_enrollments.csv" },
  // SEG-03: the campaign costs entered by hand
  { table: "campaign_costs", file: "campaign_costs.csv" },
  // EXP-01: the expenses and their categories (receipts are rows of files.csv, expense_id)
  { table: "expense_categories", file: "expense_categories.csv" },
  { table: "expenses", file: "expenses.csv" },
  // LIB-01: the content library (its files are rows of files.csv)
  { table: "library_categories", file: "library_categories.csv" },
  { table: "library_items", file: "library_items.csv" },
  // BIZ-02: the business cards (token = the card's link: /f/card/<token>)
  { table: "business_cards", file: "business_cards.csv" },
  // BIZ-01: the business page's settings (token = the page's link: /f/biz/<token>); its view counts are in schema app, not exported
  { table: "business_pages", file: "business_pages.csv" },
  // BIZ-05: the prefill form templates; the personal links (token hashes only) are in schema app, not exported
  { table: "prefill_forms", file: "prefill_forms.csv" },
  // BIZ-03: the QR codes (token = the code's link: /f/q/<token>); the daily scan counts are in schema app, not exported
  { table: "qr_codes", file: "qr_codes.csv" },
  // SPD-07: the site widgets (token = the widget's public script and form; its view counts are in schema app, not exported)
  { table: "site_widgets", file: "site_widgets.csv" },
  // CMP-06: the landing pages
  { table: "landing_pages", file: "landing_pages.csv" },
  // INT-02: provider connections (no secret: the ciphertext is in schema app and never exported)
  { table: "integrations", file: "integrations.csv" },
  // INT-03: the connections' sync log (kinds and codes only; nothing of a lead or a token)
  { table: "integration_events", file: "integration_events.csv" },
  // ADS-02 .. ADS-04: the ad platform switches, the event mappings and the pulled spend (the events are in schema app, not exported)
  { table: "ad_platform_settings", file: "ad_platform_settings.csv" },
  { table: "ad_event_mappings", file: "ad_event_mappings.csv" },
  { table: "ad_spend_days", file: "ad_spend_days.csv" },
  // CAP-11: which Meta lead form goes to whom (the arrivals are in schema app, ids only, not exported)
  { table: "meta_lead_forms", file: "meta_lead_forms.csv" },
  // TASK-06
  { table: "task_checklist_items", file: "task_checklist_items.csv" },
  { table: "checklist_templates", file: "checklist_templates.csv" },
  // PLB-01
  { table: "stage_checklist_items", file: "stage_checklist_items.csv" },
  { table: "deal_stage_checks", file: "deal_stage_checks.csv" },
  // PLB-02
  { table: "call_scripts", file: "call_scripts.csv" },
  // MSG-02
  { table: "message_templates", file: "message_templates.csv" },
  { table: "document_templates", file: "document_templates.csv" },
  // FLD-11
  { table: "validation_rules", file: "validation_rules.csv" },
  // BRN-01
  { table: "branches", file: "branches.csv" },
  { table: "member_default_branches", file: "member_default_branches.csv" },
  // CMS-01 .. CMS-04
  { table: "commission_plans", file: "commission_plans.csv" },
  { table: "commission_plan_rules", file: "commission_plan_rules.csv" },
  { table: "commission_plan_members", file: "commission_plan_members.csv" },
  { table: "commission_splits", file: "commission_splits.csv" },
  { table: "commission_statements", file: "commission_statements.csv" },
  // PRJ-01..PRJ-04
  { table: "project_stages", file: "project_stages.csv" },
  { table: "project_templates", file: "project_templates.csv" },
  { table: "projects", file: "projects.csv" },
  // FSM-01: assets installed at customers
  { table: "assets", file: "assets.csv" },
  // FSM-02: service calls and their types
  { table: "service_call_types", file: "service_call_types.csv" },
  { table: "service_calls", file: "service_calls.csv" },
  { table: "project_events", file: "project_events.csv" },
  { table: "time_entries", file: "time_entries.csv" },
  // FLD-13: the custom object types and their records (their fields are in field_definitions)
  { table: "custom_object_types", file: "custom_object_types.csv" },
  { table: "custom_object_records", file: "custom_object_records.csv" },
  // PRJ-05 (1019) ב: the employees' hourly rates (the export is the owner's; RLS reads them to owners and admins)
  { table: "member_hourly_rates", file: "member_hourly_rates.csv" },
  { table: "pipelines", file: "pipelines.csv" },
  { table: "stages", file: "stages.csv" },
  { table: "lead_statuses", file: "lead_statuses.csv" },
  { table: "lead_sources", file: "lead_sources.csv" },
  { table: "disqualify_reasons", file: "disqualify_reasons.csv" },
  { table: "deal_loss_reasons", file: "deal_loss_reasons.csv" },
  { table: "record_type_options", file: "record_types.csv" },
  { table: "tags", file: "tags.csv" },
  { table: "field_definitions", file: "custom_fields.csv" },
  // LEAD-06: where each lead custom field goes on conversion
  { table: "conversion_field_maps", file: "conversion_field_maps.csv" },
  { table: "teams", file: "teams.csv" },
  { table: "team_members", file: "team_members.csv", key: ["team_id", "user_id"] },
  { table: "whatsapp_templates", file: "whatsapp_templates.csv" },
  // GOL-01
  { table: "goals", file: "goals.csv" },
  // PRD-04
  { table: "product_categories", file: "product_categories.csv" },
  { table: "product_units", file: "product_units.csv" },
  // PRD-01
  { table: "products", file: "products.csv" },
  // PRD-06: the cost of each product (the full export is the owner's, who sees costs)
  { table: "product_costs", file: "product_costs.csv" },
  // PL-01
  { table: "price_lists", file: "price_lists.csv" },
  // PL-02
  { table: "price_list_lines", file: "price_list_lines.csv" },
  { table: "customer_prices", file: "customer_prices.csv" },
  { table: "coupons", file: "coupons.csv" },
  // PRD-09: the parts of each bundle
  { table: "product_bundle_items", file: "product_bundle_items.csv" },
  // DLI-01
  { table: "deal_lines", file: "deal_lines.csv" },
  // PRD-06 follow-up: the cost kept with each deal line (the owner sees costs)
  { table: "deal_line_costs", file: "deal_line_costs.csv" },
  // QUO-01, QUO-02
  { table: "quotes", file: "quotes.csv" },
  { table: "quote_lines", file: "quote_lines.csv" },
  // GAP-09
  { table: "quote_payment_steps", file: "quote_payment_steps.csv" },
  // QUO-09: the customer's decision on a quote (owners and admins read it)
  { table: "quote_decisions", file: "quote_decisions.csv" },
  // QUO-10: when the customer opened each quote
  { table: "quote_views", file: "quote_views.csv" },
  // APR-01 / APR-02: the approval rules, and the approvals asked for quotes before they were sent
  { table: "approval_rules", file: "approval_rules.csv" },
  { table: "approval_requests", file: "approval_requests.csv" },
  // TKT-01 .. TKT-04: support tickets, their categories, time targets and canned replies, and the internal knowledge base
  { table: "tickets", file: "tickets.csv" },
  { table: "ticket_categories", file: "ticket_categories.csv" },
  { table: "ticket_targets", file: "ticket_targets.csv" },
  { table: "ticket_canned_replies", file: "ticket_canned_replies.csv" },
  // owner (938) ב: the replies logged on tickets
  { table: "ticket_replies", file: "ticket_replies.csv" },
  { table: "kb_categories", file: "kb_categories.csv" },
  { table: "kb_articles", file: "kb_articles.csv" },
  // LIB-02: the library items sent to records by a tracked link, and when the customer opened them (never the token)
  { table: "library_links", file: "library_links.csv" },
  // MSG-03: messages sent to or received from leads and contacts (no content: ids, codes, status and times)
  { table: "messages", file: "messages.csv" },
  // WA-03 (747 א): the text of WhatsApp messages, one row per message of channel whatsapp
  { table: "whatsapp_messages", file: "whatsapp_messages.csv" },
  // CAP-14 / EML-04: the subject and plain text of inbound emails, one row per message of channel email
  { table: "email_messages", file: "email_messages.csv" },
  // ECM-03: the text visitors wrote in the site widget's chat box, one row per message of channel site
  { table: "site_chat_messages", file: "site_chat_messages.csv" },
  // MSG-07: the inbox state of each conversation (assignee, status, last message times, channels seen)
  { table: "conversation_states", file: "conversation_states.csv" },
  // WA-04: the business's WhatsApp message templates (sent through Meta); the template's id at Meta stays server-only
  { table: "whatsapp_cloud_templates", file: "whatsapp_cloud_templates.csv" },
  // ORD-01
  { table: "orders", file: "orders.csv" },
  { table: "order_lines", file: "order_lines.csv" },
  // ORD-04
  { table: "order_payment_steps", file: "order_payment_steps.csv" },
  // ORD-07
  { table: "order_deliveries", file: "order_deliveries.csv" },
  // CAL-16: who waits for a day of a booking page
  { table: "booking_waitlist_entries", file: "booking_waitlist_entries.csv" },
  // PKG-04
  { table: "cancellation_policies", file: "cancellation_policies.csv" },
  { table: "meeting_policy_events", file: "meeting_policy_events.csv" },
  // PKG-05
  { table: "class_enrollments", file: "class_enrollments.csv" },
  { table: "order_delivery_lines", file: "order_delivery_lines.csv" },
  // PAY-01
  { table: "payments", file: "payments.csv" },
  // COL-05
  { table: "customer_holds", file: "customer_holds.csv" },
  { table: "payment_promises", file: "payment_promises.csv" },
  { table: "payment_promise_documents", file: "payment_promise_documents.csv" },
  // SUB-01..05: recurring billings of customers, their lines, cycles and history
  { table: "recurring_billings", file: "recurring_billings.csv" },
  { table: "recurring_billing_lines", file: "recurring_billing_lines.csv" },
  { table: "recurring_billing_cycles", file: "recurring_billing_cycles.csv" },
  { table: "recurring_billing_events", file: "recurring_billing_events.csv" },
  // SUB-06..08: the automatic charge of a recurring billing (the saved card's last 4 digits and expiry only) and its charges
  { table: "recurring_charge_methods", file: "recurring_charge_methods.csv" },
  { table: "recurring_charges", file: "recurring_charges.csv" },
  // ORD-05
  { table: "order_decisions", file: "order_decisions.csv" },
  // SGN-02: documents sent for signature (the filled text as sent) and the customers' signatures on them
  { table: "signature_documents", file: "signature_documents.csv" },
  { table: "signature_signatures", file: "signature_signatures.csv" },
  // DOC-01
  { table: "accounting_documents", file: "accounting_documents.csv" },
  // DOC-02: the lines of a recorded document
  { table: "accounting_document_lines", file: "accounting_document_lines.csv" },
  // GAP-12: offsets of opening credits against documents
  { table: "opening_credit_allocations", file: "opening_credit_allocations.csv" },
  { table: "payment_allocations", file: "payment_allocations.csv" },
  // PAY-08
  { table: "payment_refunds", file: "payment_refunds.csv" },
  // LNK-02
  { table: "payment_links", file: "payment_links.csv" },
  // PKG-01, PKG-02: customers' punch cards and the entries they used
  { table: "punch_cards", file: "punch_cards.csv" },
  { table: "punch_card_uses", file: "punch_card_uses.csv" },
  // QUO-04
  { table: "quote_templates", file: "quote_templates.csv" },
  { table: "quote_template_lines", file: "quote_template_lines.csv" },
  // QUO-05
  { table: "quote_designs", file: "quote_design.csv" },
  // FLD-10: the business's own words for contacts, leads and deals
  { table: "org_terms", file: "terms.csv" },
  { table: "org_modules", file: "modules.csv" },
  // CON-11
  { table: "customer_status_settings", file: "customer-status-settings.csv" },
  // PKG-03
  { table: "punch_card_alert_settings", file: "punch-card-alert-settings.csv" },
  // MNY-04
  { table: "anomaly_alert_settings", file: "anomaly-alert-settings.csv" },
  // DOC-05
  { table: "invoice_provider_settings", file: "invoice-provider-settings.csv" },
  // DOC-16: the connection's sync log (kinds and codes only)
  { table: "invoice_provider_events", file: "invoice-provider-events.csv" },
  // DOC-11: the provider's documents waiting to be assigned (with the provider's customer details while open)
  { table: "invoice_document_inbox", file: "invoice-documents-to-assign.csv" },
  // RET-02
  { table: "review_request_settings", file: "review-request-settings.csv" },
  // HEB-09
  { table: "org_sending_pauses", file: "sending_pause.csv" },
  // USR-15
  { table: "org_sign_in_hours", file: "sign_in_hours.csv" },
  // MSG-05/MSG-06
  { table: "org_message_settings", file: "message_settings.csv" },
  // PRK-06
  { table: "org_privacy_settings", file: "privacy_settings.csv" },
  // RET-03: the NPS switch and the scores (ids, numbers and days only)
  { table: "nps_settings", file: "nps_settings.csv" },
  { table: "nps_responses", file: "nps_responses.csv" },
  // RET-03 follow-up (owner (976) ב): the customers' comments on their answers
  { table: "nps_response_comments", file: "nps_response_comments.csv" },
  // TKT-05: the satisfaction scores of closed tickets, and the customers' comments apart from them
  { table: "ticket_survey_responses", file: "ticket_survey_responses.csv" },
  { table: "ticket_survey_comments", file: "ticket_survey_comments.csv" },
  // RET-04: customers' referral codes
  { table: "referral_links", file: "referral_links.csv" },
  // AI-01 / AI-02: the switch and the usage log (ids, codes and numbers only; never text)
  { table: "ai_settings", file: "ai_settings.csv" },
  { table: "ai_usage_log", file: "ai_usage_log.csv" },
  // PRK-02: the request log (owners/admins read it; the full export is the owner's)
  { table: "privacy_requests", file: "privacy_requests.csv" },
  { table: "org_calendar_settings", file: "calendar_settings.csv" },
  // CAP-09
  { table: "member_leaves", file: "member_leaves.csv" },
  { table: "org_document_settings", file: "document_settings.csv" },
  { table: "org_bank_details", file: "bank_details.csv" },
  // CAP-10
  { table: "lead_response_settings", file: "response_settings.csv" },
  // QUO-03: the running number series of quotes and orders
  { table: "number_sequences", file: "number_sequences.csv" },
  // CAP-08
  { table: "lead_distribution_settings", file: "lead_distribution.csv" },
  { table: "lead_routing_rules", file: "lead_routing_rules.csv" },
  // DQL-01: the important fields per record type
  { table: "completeness_settings", file: "completeness_settings.csv" },
  // FLD-08: the card layout per record type
  { table: "card_layouts", file: "card_layouts.csv" },
  // LEAD-05: the lead score rules
  { table: "lead_score_rules", file: "lead_score_rules.csv" },
  { table: "files", file: "files.csv" },
];

// tables whose clients may not select every column: the columns the export reads (else "*")
export const EXPORT_COLUMNS: Partial<Record<ExportTableName, string>> = {
  // WA-04: the template's id at Meta is server-only (column grants)
  whatsapp_cloud_templates:
    "id, organization_id, name, language, category, body, variables, status, rejection_code, submitted_at, decided_at, created_by, created_at, updated_at, punch_card_kind, automatic_kind",
  // SGN-02 review 3: `people` (the leads and contacts a document named, for erasure) is not selected by clients (column grants)
  signature_documents:
    "id, organization_id, lead_id, contact_id, company_id, deal_id, template_id, title, body, status, sent_by, sent_at, viewed_at, signed_at, cancelled_at, cancelled_by, expires_at, content_sha256, former_lead_id, former_contact_id, former_company_id, former_deal_id, customer_deleted_at, erased_at, text_erased_at, expired_at, valid_until, renewal_on, contract_expired_at, signer_fields, created_at, updated_at",
  // SMS-01b review (8): who on the platform approved the SMS sender name is not selected by clients (column grants)
  org_message_settings:
    "id, organization_id, window_from, window_until, skip_rest_days, updated_by, created_at, updated_at, monthly_cap_email, monthly_cap_sms, monthly_cap_whatsapp, meeting_confirm, meeting_remind_day, meeting_remind_hour, sms_sender_name, sms_sender_verified_phone, sms_sender_verified_at, sms_sender_approved_at, sms_sender_rejected_at, instant_reply_default, email_tracking, email_reply_forward, campaign_click_site, campaign_click_links, whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu",
  // CNS-01: the address hash is not shown to anyone (column grants)
  consents:
    "id, organization_id, seq, lead_id, contact_id, subject_type, subject_id, channel, state, source, wording, wording_version, method, copied_from, import_job_id, cancels, lift_method, lift_note, recorded_by, created_at",
  // CMS-04: the approved lines, offsets and plan are read only through public.commission_statement (column grants)
  commission_statements:
    "id, organization_id, user_id, month, items_agorot, adjustments_agorot, total_agorot, currency, approved_by, approved_at, created_at, updated_at",
  // AI-02 review H1: the finish token's hash is never selected by clients (column grants)
  ai_usage_log:
    "id, organization_id, user_id, action, credits, month, outcome, model, input_tokens, output_tokens, credits_returned, input_trimmed, output_cut, by_automation, created_at, finished_at",
};

// readable names added next to these id columns
export const LOOKUPS: Record<string, string> = {
  owner_id: "owner",
  created_by: "created_by_name",
  recorded_by: "recorded_by_name",
  user_id: "user",
  status_id: "status",
  source_id: "source",
  stage_id: "stage",
  pipeline_id: "pipeline",
  company_id: "company",
  contact_id: "contact",
  deal_id: "deal",
  // DEAL-11: the deal a follow-up continues
  previous_deal_id: "previous_deal",
  meeting_id: "meeting",
  team_id: "team",
  type_id: "type",
  // PRD-04: a subcategory's top category
  parent_id: "parent",
  // PRD-01
  category_id: "category",
  unit_id: "unit",
  // CON-08: a company's or contact's price list
  price_list_id: "price_list",
  // LEAD-04: a lead's requested product
  requested_product_id: "requested_product",
  // HEB-08: who stands in during an absence
  deputy_id: "deputy",
  // CON-03 follow-up: a contact's role on a deal, from the list (the old code keeps "role_name")
  role_id: "role_label",
  // CON-06: the other contact of a relation
  related_contact_id: "related_contact",
  // TASK-08: the business's type of an activity or a task
  activity_type_id: "activity_type",
};

export type ExportRow = Record<string, unknown>;

const OCCASION_NAMES = new Map<string, string>(OCCASIONS.map((o) => [o.key, o.name]));

// readable columns added next to these coded ones; `table` limits one to the table it was made for
const READABLE: Record<string, { header: string; get: (value: unknown, row: ExportRow) => string; table?: ExportTableName }> = {
  // the rest days of CAL-03; 0 = Sunday … 6 = Saturday
  rest_weekdays: {
    header: "rest_days",
    get: (value) => (Array.isArray(value) ? value.map((d) => WEEKDAYS_LONG[Number(d)] ?? String(d)).join("; ") : ""),
  },
  // a key the app no longer knows stays as it is
  rest_occasions: {
    header: "rest_occasion_names",
    get: (value) => (Array.isArray(value) ? value.map((k) => OCCASION_NAMES.get(String(k)) ?? String(k)).join("; ") : ""),
  },
  // CON-03: the contact's role in the deal; a code this version does not know stays empty
  role: { header: "role_name", table: "deal_contacts", get: (value) => dealContactRoleLabel(typeof value === "string" ? value : null) ?? "" },
  // CON-01: the type of a further phone or email (mobile, work…)
  label: {
    header: "label_name",
    table: "contact_channels",
    get: (value, row) =>
      row.kind === "phone" || row.kind === "email" ? (channelTypeLabel(row.kind, typeof value === "string" ? value : null) ?? "") : "",
  },
};

// tables whose rows are named by their name column
const NAMED_BY_NAME = new Set<string>([
  "lead_statuses", "lead_sources", "stages", "pipelines", "companies", "teams", "record_type_options", "product_categories", "product_units",
  "price_lists", "products", "deal_contact_roles", "contact_relation_types", "activity_types",
]);

/**
 * id -> readable name for the LOOKUPS columns: people from their profiles, and
 * the rows of the exported tables that other rows point to; plus tag names.
 */
export function exportNames(
  data: ReadonlyArray<{ table: ExportTableName; rows: ExportRow[] }>,
  profiles: ReadonlyArray<{ id: string; full_name: string | null; email: string | null }>,
): { names: Map<string, string>; tagNames: Map<string, string> } {
  const names = new Map<string, string>();
  for (const p of profiles) names.set(p.id, p.full_name?.trim() || p.email || "");
  const tagNames = new Map<string, string>();
  for (const t of data) {
    for (const r of t.rows) {
      const id = r.id as string | undefined;
      if (!id) continue;
      if (t.table === "tags") tagNames.set(id, String(r.name ?? ""));
      if (NAMED_BY_NAME.has(t.table)) names.set(id, String(r.name ?? ""));
      if (t.table === "contacts") names.set(id, String(r.full_name ?? r.email ?? ""));
      if (t.table === "meetings") names.set(id, String(r.title ?? ""));
      if (t.table === "deals") names.set(id, String(r.name ?? ""));
    }
  }
  return { names, tagNames };
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  return csvText(typeof value === "object" ? JSON.stringify(value) : String(value));
}

/** One table as CSV for Excel: BOM, CRLF, a name column after each id in LOOKUPS, custom fields as custom:<key>. */
export function toCsv(rows: ExportRow[], names: Map<string, string>, tagNames: Map<string, string>, table?: ExportTableName): string {
  if (rows.length === 0) return "﻿";
  const customKeys = [...new Set(rows.flatMap((r) => (r.custom_fields && typeof r.custom_fields === "object" ? Object.keys(r.custom_fields as object) : [])))];
  const base = Object.keys(rows[0]).filter((k) => k !== "custom_fields");
  const columns: Array<{ header: string; get: (r: ExportRow) => unknown }> = [];
  for (const k of base) {
    columns.push({ header: k, get: (r) => r[k] });
    if (LOOKUPS[k]) columns.push({ header: LOOKUPS[k], get: (r) => (typeof r[k] === "string" ? (names.get(r[k] as string) ?? "") : "") });
    const readable = READABLE[k];
    if (readable && (!readable.table || readable.table === table)) columns.push({ header: readable.header, get: (r) => readable.get(r[k], r) });
    if (k === "tag_ids") columns.push({ header: "tags", get: (r) => ((r.tag_ids as string[] | null) ?? []).map((id) => tagNames.get(id) ?? id).join("; ") });
  }
  for (const k of customKeys) columns.push({ header: `custom:${k}`, get: (r) => ((r.custom_fields as Record<string, Json> | null) ?? {})[k] });
  const lines = [columns.map((c) => cell(c.header)).join(","), ...rows.map((r) => columns.map((c) => cell(c.get(r))).join(","))];
  return `﻿${lines.join("\r\n")}\r\n`;
}

export const EXPORT_README = `ייצוא מלא של נתוני העסק.

כל קובץ CSV הוא טבלה אחת, ונפתח ב-Excel עם עברית תקינה.
עמודות id מקשרות בין הקבצים (למשל company_id באנשי קשר הוא id בקובץ companies.csv).
ליד כל מזהה של משתמש, סטטוס, מקור, שלב, חברה, איש קשר, עסקה או פגישה מופיעה גם עמודה עם השם.
עמודות custom:... הן השדות המותאמים. רשומות עם deleted_at נמצאות בסל המחזור.
סכומים (amount_agorot) הם באגורות: מחלקים ב-100 לקבלת שקלים.
הפגישות נמצאות ב-meetings.csv (owner הוא מי שקבע את הפגישה), והמשתתפים בכל פגישה ב-meeting_participants.csv.
ימי המנוחה של העסק נמצאים ב-calendar_settings.csv: rest_weekdays הם ימי השבוע (0 = ראשון עד 6 = שבת), holidays_rest אומר אם החגים הם ימי מנוחה, holiday_eves_rest אם ערבי החג, ו-rest_occasions מועדים נוספים שבחרתם. אם הקובץ ריק, ההגדרות הן ברירת המחדל: שישי ושבת וחגים. working_hours הן שעות העבודה של העסק לפי יום (sun עד sat, כל יום רשימה של טווחים start עד end); ריק = בלי הגבלת שעות.
החופשות של העובדים נמצאות ב-member_leaves.csv: user הוא העובד, starts_on ו-ends_on הם הימים הראשון והאחרון של החופשה, kind הוא סוג ההיעדרות (reserve = במילואים, vacation = בחופשה, ריק = היעדרות אחרת), ו-deputy הוא ממלא המקום.
היעדים נמצאים ב-goals.csv: scope הוא user (חבר צוות), team (צוות) או org (כל העסק); period הוא month, quarter או year מ-period_start; metric הוא won_amount (הכנסה שנסגרה, target באגורות), won_deals, leads_handled, meetings_held או collected (גבייה, target באגורות).
המעמד של העסק במע"מ נמצא ב-document_settings.csv: vat_status הוא licensed (עוסק מורשה או חברה בע"מ), exempt (עוסק פטור), nonprofit (עמותה או מלכ"ר) או other (מעמד אחר, ששמו ב-vat_status_other, ו-other_charges_vat אומר אם הוא גובה מע"מ). legal_form היא צורת ההתאגדות. באותו קובץ פרטי העסק שמופיעים במסמכים: legal_name (שם רשמי), tax_id (מספר עוסק או ח.פ., 9 ספרות), address_line, city ו-postal_code (כתובת), phone ו-email (פרטי קשר במסמכים, והאימייל גם בהזמנות ליומן). פרטי הבנק להעברה נמצאים ב-bank_details.csv: bank_name, bank_branch, bank_account ו-bank_account_name (רק בעלים ומנהלי מערכת רואים אותם במערכת).
ההוצאות נמצאות ב-expenses.csv: spent_on התאריך, category_id הקטגוריה (מ-expense_categories.csv), supplier_company_id או supplier_contact_id הספק (או supplier_name שם ספק חופשי), amount_agorot הסכום ששולם באגורות ו-vat_agorot חלק המע"מ שבו, description התיאור, reference מספר המסמך של הספק, ו-deal_id העסקה. קבלות ההוצאות הן שורות ב-files.csv עם expense_id.
קטגוריות המוצרים נמצאות ב-product_categories.csv (parent_id היא הקטגוריה הראשית של תת-קטגוריה), ויחידות המידה ב-product_units.csv. המוצרים נמצאים ב-products.csv: price_agorot הוא המחיר באגורות כפי שהוקלד, ו-price_includes_vat אומר אם הוא כולל מע"מ; archived_at מסמן מוצר בארכיון, ו-custom_fields הם השדות המותאמים של המוצר (המפתח של כל שדה מ-field_definitions.csv, שם object_type הוא product). העלות של כל מוצר נמצאת ב-product_costs.csv: product_id הוא המוצר ו-cost_agorot העלות ליחידה באגורות.
המחירונים נמצאים ב-price_lists.csv: valid_from ו-valid_to הם התאריכים שבהם המחירון בתוקף (ריק = בלי הגבלה), is_active אומר אם הוא פעיל, ו-prices_include_vat אומר אם המחירים הקבועים במחירון כוללים מע"מ. מחירון ברירת המחדל הוא המחיר שבכל מוצר. המחירים שבכל מחירון נמצאים ב-price_list_lines.csv: min_quantity היא הכמות שממנה השורה חלה (0 = כל כמות), ובכל שורה יש מחיר קבוע באגורות (price_agorot; price_includes_vat בשורה מעתיק את ההגדרה של המחירון) או הנחה מהמחיר של המוצר (discount_bp, ב-1/100 של אחוז: 1000 = 10%).
החבילות הן מוצרים מסוג bundle, והרכיבים של כל חבילה נמצאים ב-product_bundle_items.csv: bundle_id היא החבילה, component_id הוא המוצר שבתוכה, ו-quantity היא הכמות שלו בחבילה אחת.
פרטי החיוב של חברות ואנשי קשר נמצאים בעמודות של companies.csv ושל contacts.csv: billing_name (שם לחשבונית), billing_tax_id (באנשי קשר: מספר עוסק או ת"ז; בחברה המספר הוא tax_id), billing_address ו-shipping_address (כתובת לחיוב ולמשלוח), billing_email (אימייל לחשבוניות), payment_terms (immediate = מיידי, net = מספר ימים מתאריך המסמך, eom = שוטף + מספר ימים) עם payment_days, ו-price_list_id עם שם המחירון ב-price_list.
המוצר שליד ביקש נמצא ב-leads.csv: requested_product_id ושם המוצר ב-requested_product.
טלפונים ומיילים נוספים של אנשי קשר נמצאים ב-contact_channels.csv (kind הוא phone או email, ו-label_name הוא הסוג: נייד, עבודה וכו'). הטלפון והמייל הראשיים נמצאים ב-contacts.csv.
כל החברות של כל איש קשר נמצאות ב-contact_companies.csv, עם התפקיד שלו באותה חברה (title); is_primary מסמן את החברה הראשית, שהיא גם company_id ב-contacts.csv.
הקשרים בין אנשי קשר נמצאים ב-contact_relations.csv: contact_id הוא הצד הראשון (או lead_id, כשליד הפנה את איש הקשר), related_contact_id הצד השני, ו-type_id סוג הקשר. סוגי הקשר נמצאים ב-contact_relation_types.csv: name נקרא מהצד הראשון ("הורה של"), ו-reverse_name מהצד השני ("ילד/ה של"; ריק = אותו דבר משני הצדדים).
אנשי הקשר בכל עסקה נמצאים ב-deal_contacts.csv, עם התפקיד שלהם בעסקה (role_name).
שורות המוצרים בעסקאות נמצאות ב-deal_lines.csv: deal_id היא העסקה, product_id המוצר (ריק = שורה חופשית), description התיאור, quantity הכמות, unit_price_agorot מחיר היחידה באגורות, ההנחה בשורה ב-discount_bp (1/100 של אחוז) או ב-discount_agorot, ו-total_agorot סכום השורה אחרי ההנחה. price_includes_vat אומר אם המחירים בשורה כוללים מע"מ, ו-price_list_name הוא המחירון שממנו נלקח המחיר. העלות של כל שורה נמצאת ב-deal_line_costs.csv: deal_line_id היא השורה ו-cost_agorot העלות ליחידה באגורות, כפי שנשמרה כשהשורה נוצרה.
הצעות המחיר נמצאות ב-quotes.csv: title הכותרת, status המצב (draft = טיוטה), deal_id, contact_id ו-company_id הלקוח, quote_date התאריך ו-valid_until התוקף. הסכומים באגורות: subtotal_agorot (השורות), discount_total_agorot (הנחה על ההצעה), net_total_agorot (לפני מע"מ), vat_agorot ו-total_agorot; vat_rate_bp הוא שיעור המע"מ ב-1/100 של אחוז, ו-no_vat_reason סיבה להצעה בלי מע"מ (eilat = אילת, abroad = לקוח בחו"ל, other = אחר, עם no_vat_note). השורות נמצאות ב-quote_lines.csv: quote_id ההצעה, kind הוא item (שורה) או group (כותרת של קבוצה), name ו-description, quantity, unit_price_agorot, ההנחה, total_agorot, ו-is_optional / optional_selected לשורת רשות ואם נבחרה. לוח התשלומים של הצעה נמצא ב-quote_payment_steps.csv: quote_id ההצעה, name שם התשלום, percent_bp האחוז ב-1/100 של אחוז (10000 = 100%), due_date המועד ו-milestone אבן הדרך. ההחלטות של הלקוחות על הצעות נמצאות ב-quote_decisions.csv: quote_id ההצעה, decision אושרה (accepted) או נדחתה (rejected), decided_at המועד, signer_name ו-signer_id_number החותם, signature_kind ציור (drawn) או שם מוקלד (typed) עם signature_image תמונת החתימה, wording_version נוסח תיבת האישור, content_sha256 טביעת הגרסה שנחתמה, optional_line_ids שורות הרשות שהלקוח בחר, choice_sha256 טביעת הבחירה שאושרה, sent_total_agorot ו-accepted_total_agorot הסכום כפי שנשלח וכפי שאושר (באגורות, כולל מע"מ), ip ו-user_agent הכתובת והדפדפן, ו-decline_reason סיבת הדחייה. הצפיות של הלקוח בכל הצעה נמצאות ב-quote_views.csv: quote_id ההצעה, first_viewed_at הצפייה הראשונה, last_viewed_at הצפייה האחרונה ו-view_count מספר הצפיות. פריטי ספריית התוכן שנשלחו ללקוחות בקישור אישי נמצאים ב-library_links.csv: library_item_id הפריט, lead_id, contact_id, company_id או deal_id הרשומה, created_by מי שלח ו-created_at מתי, revoked_at מתי הקישור בוטל, first_viewed_at ו-last_viewed_at הפתיחה הראשונה והאחרונה ו-view_count מספר הפתיחות. הקישור עצמו לא נשמר במערכת.
ההזמנות נמצאות ב-orders.csv: number_display המספר (ריק = טיוטה), status המצב (draft = טיוטה, new = חדשה, in_progress = בטיפול, partly_delivered = סופקה חלקית, delivered = סופקה, cancelled = בוטלה), source המקור (manual = ידנית, quote = מהצעת מחיר, quote_id ההצעה; deal = מעסקה), deal_id, contact_id ו-company_id הלקוח, delivery_contact_id איש הקשר למשלוח, order_date התאריך, delivery_date מועד האספקה ו-shipping_address כתובת המשלוח. הסכומים באגורות כמו בהצעות. השורות נמצאות ב-order_lines.csv: order_id ההזמנה, name ו-description, quantity, unit_price_agorot, ההנחה, billing (one_time = חד-פעמי, monthly = חודשי, quarterly = רבעוני, yearly = שנתי) ו-total_agorot. לוח התשלומים של הזמנה נמצא ב-order_payment_steps.csv: order_id ההזמנה, name שם התשלום, percent_bp האחוז ב-1/100 של אחוז (10000 = 100%), due_date המועד ו-milestone אבן הדרך. המשלוחים של הזמנות נמצאים ב-order_deliveries.csv: order_id ההזמנה, number_display מספר תעודת המשלוח, status המצב (pending = בהכנה, shipped = נשלח, delivered = נמסר, returned = הוחזר, cancelled = בוטל), carrier חברת המשלוחים, tracking_number ו-tracking_url מספר המעקב והקישור למעקב, shipped_at ו-delivered_at מתי נשלח ומתי נמסר; מה שכל משלוח כולל נמצא ב-order_delivery_lines.csv: delivery_id המשלוח, order_line_id שורת ההזמנה ו-quantity הכמות. התשובות של הלקוחות בקישור להזמנה נמצאות ב-order_decisions.csv: order_id ההזמנה, decision אושרה (accepted) או נדחתה (rejected), decided_at המועד, ופרטי החותם כמו בהצעות. המסמכים שנשלחו לחתימה נמצאים ב-signature_documents.csv: lead_id, contact_id, company_id או deal_id הרשומה, template_id התבנית, title הכותרת, body הנוסח המלא כפי שנשלח, status המצב (sent = נשלח, viewed = נצפה, signed = נחתם, cancelled = בוטל), sent_at, viewed_at, signed_at ו-expires_at הזמנים, ו-content_sha256 טביעת המסמך כפי שהוצג. במסמך חתום valid_until הוא היום האחרון של התוקף, renewal_on מועד החידוש ו-contract_expired_at מתי נמצא שהתוקף עבר ומשימות החידוש הפתוחות נסגרו. החתימות עליהם נמצאות ב-signature_signatures.csv: document_id המסמך, signer_name ו-signer_id_number החותם, signature_kind ציור (drawn) או שם מוקלד (typed) עם signature_image תמונת החתימה, wording_version נוסח תיבת האישור, ip ו-user_agent הכתובת והדפדפן. במסמך עם שדות שהחותם ממלא, signer_fields ב-signature_documents.csv הם השדות כפי שנשלחו, field_values הם הערכים שמילא החותם, field_outcomes מה קרה לכל ערך ברשומה (written = נכנס לשדה ריק, same = כבר היה אותו ערך, kept = היה ערך אחר והוא נשאר, skipped = לא נכנס, none = נשמר רק במסמך), ו-fields_sha256 טביעת המסמך עם הערכים. המסמכים החשבונאיים שהופקו מחוץ למערכת ונרשמו נמצאים ב-accounting_documents.csv: deal_id או contact_id הרשומה, doc_type הסוג (tax_invoice = חשבונית מס, tax_invoice_receipt = חשבונית מס/קבלה, receipt = קבלה, credit_invoice = חשבונית זיכוי, proforma = חשבונית עסקה, opening_balance = יתרת פתיחה), number המספר, doc_date התאריך, amount_agorot הסכום באגורות, ו-status (active = רשום, cancelled = בוטל, עם cancel_reason); בחשבונית מס, בחשבון עסקה וביתרת פתיחה של חוב due_date הוא מועד התשלום. allocation_number הוא מספר ההקצאה של רשות המסים (כשספק החשבוניות לא קיבל מספר, allocation_failed_at מתי זה נרשם ו-allocation_error_code הסיבה: tax_authority_refused = רשות המסים סירבה, tax_authority_unavailable = השירות לא היה זמין, customer_tax_id = חסר מספר עוסק תקין של הלקוח, business_not_authorized = העסק לא מחובר לרשות המסים אצל הספק, invalid_number = הספק החזיר מספר לא תקין, other = סיבה אחרת), net_agorot ו-vat_agorot הם הסכום לפני מע"מ והמע"מ כפי שהודפסו (vat_rate_bp שיעור המע"מ ב-1/100 של אחוז), quote_id ההצעה שהמסמך הופק ממנה, original_document_id המסמך שחשבונית זיכוי מתייחסת אליו, ו-provider / provider_document_id ספק החשבוניות והמזהה אצלו (ריק = נרשם ידנית). שורות המסמכים נמצאות ב-accounting_document_lines.csv: document_id המסמך, position המקום, product_id המוצר, description התיאור, quantity, unit_price_agorot, discount_agorot, vat_exempt (פטור ממע"מ) ו-total_agorot. ביתרת פתיחה (יתרה של לקוח מהמערכת הקודמת) number ריק, doc_date הוא התאריך שהיתרה נכונה לו, amount_agorot חיובי לחוב של הלקוח ושלילי לזכות שלו, והלקוח הוא contact_id (איש קשר) או company_id (חברה); ללקוח יש יתרת פתיחה אחת בתוקף, והקודמות מבוטלות עם הסיבה. התשלומים שהתקבלו נמצאים ב-payments.csv: deal_id או contact_id הרשומה, amount_agorot הסכום באגורות, paid_on התאריך, method האמצעי (credit = אשראי, עם installments מספר התשלומים; transfer = העברה בנקאית, cash = מזומן, cheque = צ'ק, bit_paybox = Bit או PayBox, standing_order = הוראת קבע, other = אחר), reference האסמכתא, note ההערה, ו-status המצב (recorded = נרשם, confirmed = אושר, failed = נכשל, refunded = הוחזר, cancelled = בוטל, עם cancel_reason הסיבה). תשלום לא נמחק: הוא מבוטל, ולא נספר בסכומים. בצ'ק: cheque_number המספר, cheque_bank קוד הבנק של בנק ישראל (other = בנק בחו"ל, עם cheque_bank_name), cheque_branch הסניף, cheque_account מספר החשבון, cheque_due_date תאריך הפירעון, cheque_status המצב (in_hand = ביד, deposited = הופקד, cleared = נפרע, bounced = חזר) ו-cheque_unbounce_reason הסיבה להחזרה ממצב "חזר". is_advance מסמן מקדמה, עם advance_quote_id או advance_order_id ההצעה או ההזמנה שעל חשבונן. השיוכים של תשלומים למסמכים נמצאים ב-payment_allocations.csv: payment_id התשלום, document_id המסמך (חשבונית מס, חשבון עסקה או יתרת פתיחה של חוב), amount_agorot הסכום באגורות, released_at מתי השיוך שוחרר כי התשלום או המסמך בוטלו, ו-removed_at מתי בוטל ביד; רק שיוך בלי שני אלה נספר. חשבונית מס שמחליפה חשבון עסקה מציינת אותו ב-proforma_id. ההחזרים של תשלומים נמצאים ב-payment_refunds.csv: payment_id התשלום, amount_agorot הסכום שהוחזר באגורות, refunded_on התאריך, method איך הוחזר (אותם קודים כמו בתשלומים), reference ו-note, credit_document_id חשבונית הזיכוי (רשות), ו-status (active = בתוקף, cancelled = בוטל, עם cancel_reason). ביתרות, בשיוכים ובחוב של הלקוח תשלום נספר בסכום שלו פחות ההחזרים שבתוקף; בדוח הגבייה וביעדי גבייה התשלום נספר במלואו בחודש שלו, וכל החזר שבתוקף נספר בנפרד, כסכום שלילי, בחודש שבו הוחזר. תשלום שהוחזר במלואו מסומן refunded. קישורי התשלום נמצאים ב-payment_links.csv: quote_id, order_id, accounting_document_id או contact_id המקור (סכום חופשי = contact_id), amount_agorot הסכום באגורות, max_installments מספר התשלומים המרבי, expires_on היום האחרון, provider ספק הסליקה ו-provider_link_id המזהה אצלו, ו-status המצב (pending = ממתין, paid = שולם, failed = נכשל, expired = פג תוקף, cancelled = בוטל). ניסיון תשלום שנכשל לא סוגר את הקישור: failed_at הוא הפעם הראשונה שספק הסליקה דיווח על ניסיון כזה, והקישור נשאר ממתין, כדי שהלקוח יוכל לנסות שוב. opened_at הוא הפעם הראשונה שהלקוח פתח את דף התשלום, ו-abandoned_at מתי הקישור נחשב נטוש (נפתח ולא שולם תוך 24 שעות, או פג בלי תשלום). קישור לסכום חופשי ששולם נשאר גם אחרי שאיש הקשר שלו נמחק לצמיתות, כדי שאפשר יהיה להחזיר את התשלום: contact_id בו ריק, former_contact_id הוא איש הקשר שהיה, ו-customer_deleted_at מתי נמחק. הקיזוזים של יתרות פתיחה של זכות מול מסמכים נמצאים ב-opening_credit_allocations.csv: credit_document_id יתרת הפתיחה (הזכות), document_id המסמך שהיא קוזזה מולו, amount_agorot הסכום באגורות, ו-released_at / removed_at כמו בשיוכים; רק קיזוז בלי שני אלה נספר. סימוני "לא למכור עד הסדרת חוב" נמצאים ב-customer_holds.csv: contact_id או company_id הלקוח, reason הסיבה, created_at מתי סומן, ו-cleared_at מתי הוסר (ריק = בתוקף). הבטחות התשלום נמצאות ב-payment_promises.csv: document_id המסמך, או contact_id / company_id כשההבטחה היא ללקוח כולו, promised_date התאריך שהלקוח התחייב אליו, ו-note הערת הגבייה. המסמכים שהבטחה ללקוח חלה עליהם (הפתוחים ברגע ההבטחה) נמצאים ב-payment_promise_documents.csv: promise_id ההבטחה ו-document_id המסמך. החיובים החוזרים של לקוחות נמצאים ב-recurring_billings.csv: contact_id או company_id הלקוח, deal_id העסקה שממנה נוצר, name השם, cycle המחזור (monthly = חודשי, quarterly = רבעוני, yearly = שנתי), start_date תאריך ההתחלה, billing_day יום החיוב בחודש, end_date תאריך הסיום (ריק = עד הודעה חדשה), commitment_months תקופת ההתחייבות בחודשים, amount_agorot הסכום של מחזור אחד לפני מע"מ, next_cycle_on המחזור הבא, ו-status המצב (active = פעיל, paused = מושהה, cancelled = בוטל עם cancel_reason, failed = נכשל). השורות שלהם ב-recurring_billing_lines.csv (billing_id החיוב, כמו שורות העסקה), המחזורים ב-recurring_billing_cycles.csv (cycle_on תאריך המחזור, period_end סוף התקופה, net_agorot, vat_agorot ו-total_agorot הסכומים, status: due = ממתין למסמך, documented = נרשם מסמך accounting_document_id, skipped = דולג), וההיסטוריה ב-recurring_billing_events.csv (kind מה קרה, ובשינוי מחיר old_amount_agorot ו-new_amount_agorot). בחיוב אוטומטי, recurring_charge_methods.csv מראה לכל חיוב חוזר אם הוא מחויב אוטומטית (enabled) ואת הכרטיס השמור לתצוגה בלבד (card_last4 ארבע הספרות האחרונות, card_exp_month ו-card_exp_year התוקף; מספר הכרטיס לא נשמר אצלנו), והחיובים עצמם ב-recurring_charges.csv (cycle_id המחזור, attempt הניסיון: 1 = חיוב המחזור, 2-4 = הניסיונות החוזרים, amount_agorot הסכום, status: pending = ממתין, paid = חויב עם payment_id התשלום שנרשם, failed = נדחה, unrecorded = לא ידוע אם חויב, cancelled = לא בוצע, ו-close_outcome כשנסגר ידנית).
תבניות ההצעה נמצאות ב-quote_templates.csv (name השם, notes ו-terms, ו-prices_include_vat אם המחירים בתבנית כוללים מע"מ), והשורות שלהן ב-quote_template_lines.csv: template_id התבנית, ושאר העמודות כמו בשורות ההצעה. unit_price_agorot ריק בשורת מוצר פירושו שהמחיר נלקח מהקטלוג כשמשתמשים בתבנית.
חלוקת הלידים נמצאת ב-lead_distribution.csv: method הוא round_robin (סבב), weighted (לפי משקל) או load (לפי עומס פתוח), ו-weights הם המשקלים של העובדים (מזהה משתמש ומספר מ-1 עד 10; מי שלא מופיע שוקל 1). כללי החלוקה נמצאים ב-lead_routing_rules.csv: ליד מהמקור source_id, עם המוצר product_id, בשפה locale ו/או עם הערך field_value בשדה field_key (כל מה שמולא בכלל צריך להתאים) נשלח לצוות team_id או לאדם user_id, לפי הסדר position, ורק כללים עם is_active.
חברי כל צוות נמצאים ב-team_members.csv (is_manager אומר אם הוא מנהל הצוות), ותבניות הודעות הוואטסאפ ב-whatsapp_templates.csv (תבניות שנשלחות מהמספר המחובר ב-whatsapp_cloud_templates.csv: name השם, language השפה, category הסוג (marketing = שיווק, utility = שירות, authentication = אימות), body הטקסט, status המצב (draft = טיוטה, pending = ממתינה לאישור, approved = מאושרת, rejected = נדחתה, paused = מושהית), ו-punch_card_kind התבנית שמשמשת להודעת כרטיסייה אוטומטית: low = נשארו מעט כניסות, expiry = התוקף מתקרב, ו-automatic_kind התבנית שמשמשת להודעה אוטומטית: meeting_confirm = אישור פגישה, meeting_moved = שינוי מועד פגישה, meeting_day = תזכורת יום לפני, meeting_hour = תזכורת שעה לפני, collection_reminder = תזכורת לתשלום). ההודעות שנשלחו ללידים ולאנשי קשר או התקבלו מהם נמצאות ב-messages.csv: lead_id או contact_id הרשומה, channel הערוץ (email, sms, whatsapp, site = הצ'אט באתר), direction הכיוון (outbound = יוצאת, inbound = נכנסת), status מצב המסירה (sent = נשלחה, delivered = נמסרה, read = נקראה, failed = נכשלה, received = התקבלה), provider ו-provider_message_id הספק ומזהה ההודעה אצלו, ו-provider_error_code קוד השגיאה של הספק כשהשליחה נכשלה. תוכן ההודעה לא נשמר במערכת, חוץ מהודעות WhatsApp: הטקסט שלהן נמצא ב-whatsapp_messages.csv (message_id ההודעה ב-messages.csv, message_type סוג ההודעה, למשל text = טקסט או image = תמונה, ו-body הטקסט עצמו; ריק כשאין טקסט), ואימיילים נכנסים: הנושא והטקסט שלהם נמצאים ב-email_messages.csv (message_id ההודעה ב-messages.csv, subject הנושא, body הטקסט בלי עיצוב, attachment_count מספר הקבצים המצורפים, attachment_file_ids הקבצים שנשמרו כקבצי הרשומה (ב-files.csv), ו-attachments_not_stored כמה לא נשמרו ומדוע: type = סוג לא נתמך, size = ריק או גדול מ-25MB, quota = נגמר נפח האחסון, daily_limit = מכסה יומית, too_many = יותר מ-10 באימייל, record_gone = הרשומה בסל המחזור, feature_off = לא בחבילה, provider / unavailable = לא התקבל מהספק, expired = לא נשמר בזמן; forwarded_to המשתמשים שתשובת הלקוח הועברה לתיבת האימייל שלהם, ו-forward_off = true כשהתשובה לא הועברה לאימייל כי ההעברה כבויה בהגדרות העסק), והודעות מהצ'אט באתר: הטקסט שהגולש כתב נמצא ב-site_chat_messages.csv (message_id ההודעה ב-messages.csv, body הטקסט). מצב כל שיחה בתיבת השיחות נמצא ב-conversation_states.csv: lead_id או contact_id הרשומה, assigned_to הנציג שהשיחה מוקצית לו (ריק = לא מוקצה), status המצב (open = פתוחה, waiting = ממתינה, closed = סגורה), last_message_at ו-last_inbound_at זמן ההודעה האחרונה וההודעה הנכנסת האחרונה, ו-channels הערוצים שבהם היו הודעות. הכרטיסיות של הלקוחות נמצאות ב-punch_cards.csv: contact_id הלקוח, product_id המוצר, name השם, entries_total מספר הכניסות, validity_count ו-validity_unit התוקף (days = ימים, months = חודשים), status המצב (pending = ממתינה לתשלום, active = פעילה, cancelled = בוטלה, עם cancel_reason), payment_id התשלום שפתח אותה, activated_at מתי הופעלה (activated_manually = הופעלה ידנית) ו-expires_on היום האחרון שאפשר להשתמש בה; price_agorot המחיר שבו נמכרה באגורות (currency המטבע), order_line_id או quote_line_id ו-unit_no השורה בהזמנה או בהצעה שממנה נפתחה מעצמה, payment_void_at מתי התשלום שלה הפסיק להיספר, ו-former_contact_ids אנשי הקשר שהחזיקו בה קודם; import_job_id הייבוא שפתח אותה עם היתרה מהמערכת הקודמת (ריק כשלא נפתחה בייבוא). הכניסות שנוצלו נמצאות ב-punch_card_uses.csv: card_id הכרטיסייה, meeting_id הפגישה, used_on התאריך, ו-returned_at מתי הכניסה הוחזרה (return_kind: meeting = הפגישה כבר לא "התקיימה", manual = הוחזרה ידנית, עם return_reason); רק כניסה שלא הוחזרה נספרת. imported = true היא כניסה שנוצלה במערכת הקודמת ונרשמה בייבוא (בלי פגישה, בתאריך הייבוא); כניסה כזו לא מוחזרת.
הקבצים שצורפו לרשומות נמצאים בתיקייה files, בשם <id>-<שם הקובץ>, ו-files.csv אומר לאיזו רשומה כל אחד שייך (או, ב-accounting_document_id, לאיזה מסמך חשבונאי, ב-payment_id לאיזה תשלום, ב-project_id לאיזה פרויקט, ב-product_id של איזה מוצר היא התמונה, וב-quote_id של איזו הצעת מחיר הוא קובץ ה-PDF שנשמר כשנשלחה; quote_signed מסמן את ה-PDF החתום שנשמר כשהלקוח אישר אותה), ו-previous_id לאיזו גרסה קודמת. קובץ עם custom_field_key הוא קובץ של שדה מסוג קובץ ברשומה (המפתח של השדה): הקובץ הנוכחי הוא זה שמזהה שלו הוא הערך של השדה ב-custom_fields, וקובץ שהוחלף נשמר כגרסה קודמת שלו (previous_id). בשדה מסוג קישור לרשומה הערך הוא מזהה הרשומה המקושרת.
`;
