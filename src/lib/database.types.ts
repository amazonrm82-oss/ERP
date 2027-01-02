// Hand-written types for the part of the schema this app uses.
// Source of truth: supabase/migrations/*.sql. Keep the two in sync; replace
// this file with `supabase gen types typescript` once a project is linked.
//
// Notes that are easy to get wrong:
//   * bigint columns (amount_agorot, budget_agorot) arrive as JS numbers. Values
//     above Number.MAX_SAFE_INTEGER agorot are far outside this product's range.
//   * `Insert` lists only columns a signed-in client may write (column grants
//     and triggers reject or overwrite the rest).
//   * Relationships are left empty on purpose: queries here never use
//     PostgREST embedding, they fetch lookups separately and join in code.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type MembershipRole = "owner" | "admin" | "manager" | "member" | "viewer";
export type MembershipStatus = "active" | "suspended";
export type SeatType = "full" | "view";
export type OrgStatus = "trial" | "active" | "past_due" | "read_only" | "suspended" | "cancelled";
export type RecordVisibility = "org" | "team" | "own";
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "cancelled";
export type BillingCycle = "monthly" | "annual";
export type StageKind = "open" | "won" | "lost";
export type LeadStatusKind = "open" | "converted" | "disqualified";
export type TaskStatus = "open" | "done" | "cancelled";
export type ViewScope = "private" | "team" | "org";

type Table<Row, Insert, Update = Partial<Insert>> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

// A table the client can only read.
type ReadOnlyTable<Row> = Table<Row, Record<string, never>, Record<string, never>>;

export type ListPreferencesRow = {
  id: string;
  organization_id: string;
  user_id: string;
  object_type: string;
  columns: Json;
  updated_at: string;
};

// USR-11 / WAB-03 (migration daily_digest): the person's own daily summary email switch and time (05:00..12:00, quarter
// hours, the business's zone); user_id comes from the session; no row = off
export type DigestSettingsRow = {
  id: string;
  organization_id: string;
  user_id: string;
  enabled: boolean;
  send_at: string;
  // owner (377) ב: server only, when the stop link in an email switched it off
  stopped_by_link_at: string | null;
  // owner (817) ב: the person asked not to get customers' email replies by email in this business (false by default)
  email_reply_forward_off: boolean;
  // USR-02 (owner (823) ב): the kinds the person gets by email in this business ('lead_new' | 'mention' | 'assigned'); [] = none
  notify_email_kinds: string[];
  created_at: string;
  updated_at: string;
};

// RPT-03 (migration scheduled_reports): a report sent by email on a schedule, with a link only; owners and admins write
export type ReportScheduleRow = {
  id: string;
  organization_id: string;
  report_key: string;
  // null for a report without a period filter (yesterday | last_7 | this_month | last_month | last_30; a check constraint, so typed as text)
  period: string | null;
  // "daily" | "weekly" (a check constraint)
  frequency: string;
  // weekly only: 0 = Sunday .. 6 = Saturday
  weekday: number | null;
  send_at: string;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// RPT-04: a saved report builder spec; shared_roles are manager | member | viewer (a check constraint)
export type CustomReportRow = {
  id: string;
  organization_id: string;
  name: string;
  spec: Json;
  shared_roles: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// RPT-05
export type DashboardRow = {
  id: string;
  organization_id: string;
  name: string;
  shared_roles: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type DashboardWidgetRow = {
  id: string;
  organization_id: string;
  dashboard_id: string;
  report_id: string;
  position: number;
  // 1 = half a row, 2 = a full row
  width: number;
  created_at: string;
  updated_at: string;
};

export type ReportScheduleRecipientRow = {
  id: string;
  organization_id: string;
  schedule_id: string;
  user_id: string;
  created_at: string;
};

// DQL-01 (migration record_completeness): one row per organization and record type (lead | contact | company | deal);
// fields = built-in keys or "cf:<key>" (src/features/data-quality/completeness.ts)
export type CompletenessSettingsRow = {
  id: string;
  organization_id: string;
  object_type: string;
  fields: string[];
  created_at: string;
  updated_at: string;
};

// FLD-08: the groups of the record details card per organization and type; groups = [{title, columns, fields}]. No row = default.
export type CardLayoutRow = {
  id: string;
  organization_id: string;
  object_type: string;
  groups: Json;
  created_at: string;
  updated_at: string;
};

// LEAD-05: one lead score rule; field = a built-in key, cf:<key> or activity:<type> (src/features/lead-score/rules.ts)
export type LeadScoreRuleRow = {
  id: string;
  organization_id: string;
  field: string;
  // "filled" | "empty" | "eq" | "neq" | "gte" | "lte" (check constraint)
  op: string;
  value: string | null;
  points: number;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// PRM-01: the extra permissions of one manager or member (keys of app.member_permission_keys()).
// Clients only read; set_member_permissions() writes.
export type MemberPermissionsRow = {
  id: string;
  organization_id: string;
  user_id: string;
  permissions: string[];
  created_at: string;
  updated_at: string;
  updated_by: string | null;
};

// LEAD-06: where a lead custom field goes on conversion. No row = mode "auto" (same label and type, 0029).
export type ConversionFieldMapRow = {
  id: string;
  organization_id: string;
  lead_field_id: string;
  // "contact" | "deal" (check constraint)
  target_type: string;
  // "auto" (same-label rule) | "none" (not copied) | "field" (target_field_id)
  mode: string;
  target_field_id: string | null;
  // server only: the picked field was deleted (FK set null) and no person has written the row since
  target_removed: boolean;
  created_at: string;
  updated_at: string;
};

// CAL-03 (calendar settings migration): the organization's rest days; 0 = Sunday … 6 = Saturday
export type OrgCalendarSettingsRow = {
  id: string;
  organization_id: string;
  rest_weekdays: number[];
  holidays_rest: boolean;
  holiday_eves_rest: boolean;
  // CAL-03 (migration 0094): occasions chosen as rest days one by one (keys of OCCASIONS)
  rest_occasions: string[];
  // CAP-09 (migration working_hours_leave): the business's weekly hours (shape of profiles.working_hours); null = no hours limit
  working_hours: Json | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};
type OrgCalendarSettingsWrite = {
  rest_weekdays?: number[];
  holidays_rest?: boolean;
  holiday_eves_rest?: boolean;
  rest_occasions?: string[];
  working_hours?: Json | null;
};

// CAP-09 (migration working_hours_leave): leave / absence of a member, dates in the person's zone, both ends included
export type MemberLeaveRow = {
  id: string;
  organization_id: string;
  user_id: string;
  starts_on: string;
  ends_on: string;
  // HEB-08 (migration absence_deputy): null = a plain leave; 'reserve' = במילואים, 'vacation' = בחופשה (LEAVE_KINDS)
  kind: string | null;
  // HEB-08: who stands in during the absence (an active member, checked by trigger)
  deputy_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// TAX-01 (migration tax_status): the business's tax status, at most one row per organization
export type OrgDocumentSettingsRow = {
  id: string;
  organization_id: string;
  // text with a check: individual | company | partnership | nonprofit | other
  legal_form: string | null;
  // text with a check: licensed | exempt | nonprofit | other; null = not set yet
  vat_status: string | null;
  vat_status_other: string | null;
  other_charges_vat: boolean | null;
  // TAX-02 (migration business_documents_details): the business as documents show it
  legal_name: string | null;
  tax_id: string | null;
  address_line: string | null;
  city: string | null;
  postal_code: string | null;
  phone: string | null;
  email: string | null;
  // TAX-04 (migration prices_include_vat): prices typed and shown including VAT
  prices_include_vat: boolean;
  // QUO-13 (migration quote_accept_deal): text with a check: auto | ask | none (what an accepted quote does to its deal)
  quote_accept_deal: string;
  // GAP-08 (migration quick_sale): the sales process of quick sales; null, hidden or deleted = the default one
  quick_sale_pipeline_id: string | null;
  // CAL-13 (migration meeting_order_draft): text with a check: button | auto (a held meeting's draft order)
  meeting_order_draft: string;
  // SGN-03 (migration signature_status_reminders): business days after sending until the reminder task, 0 = off (0..30)
  signature_reminder_days: number;
  // SGN-03 (owner (249) א): the customer's one reminder 2 days before a document's last day (default on)
  signature_customer_reminder: boolean;
  // QUO-18 (owner (383) א, migration quote_reminders): automatic quote reminders to the customer (default off)
  quote_customer_reminder: boolean;
  // QUO-19 (owner (484) ב, migration quote_accept_deposit_link): a payment link for the schedule's first step when the
  // customer accepts a quote on its page (default off)
  quote_accept_deposit_link: boolean;
  // SGN-04 (migration contract_renewals): days before a signed contract's renewal day (else its last day) the alert task is
  // made, 0 = off (0..365)
  contract_renewal_days: number;
  // COL-07 (migration collection_customer_reminders): every COL-04 stage also queues a message to the customer (default off)
  collection_customer_reminder: boolean;
  // COL-07 owner (256) ג: the COL-04 stages (days from the due date: -3, 0, 7, 14) that go to the customer; default {0,7,14}
  collection_customer_stages: number[];
  // DOC-15 (owner (413) ג, migration document_links): text with a check: system | provider (how a document goes to the
  // customer by email: our email with the link, or the invoicing provider); default system
  document_delivery: string;
  // SUB-02 (migration recurring_cycle_documents): text with a check: none | tax_invoice | proforma (the document each
  // recurring billing cycle asks the invoice provider for); default none
  recurring_cycle_document: string;
  // LNK-04 (migration payment_link_documents): text with a check: none | receipt | invoice_receipt (the document a payment
  // made through a payment link asks the invoice provider for); default none
  payment_link_document: string;
  // SUB-09 (migration recurring_auto_charge): days before a recurring billing's commitment end or yearly renewal that the
  // owners and the rep are told, 0..90 (0 = off); default 30
  recurring_notice_days: number;
  // SUB-08, owner (789) ב (migration recurring_card_update_notice): after a failed automatic recurring charge the customer gets
  // one service message with the provider's page to update the card; default true
  recurring_charge_customer_notice: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};
// CAP-10 (migration response_target): the response target for a new lead and what happens when it is missed;
// at most one row per organization, no row = 60 minutes / notify
export type LeadResponseSettingsRow = {
  id: string;
  organization_id: string;
  // working minutes, 5..1440
  target_minutes: number;
  // text with a check: notify | pass_on | none
  breach_action: string;
  // SPD-03 (migration lead_pass_on): passes per lead before the managers are only notified, 1..5
  max_passes: number;
  created_at: string;
  updated_at: string;
};
type LeadResponseSettingsWrite = {
  target_minutes?: number;
  breach_action?: string;
  max_passes?: number;
};
// QUO-03 (migration number_sequences): one running series per organization and kind
export type NumberSequenceRow = {
  id: string;
  organization_id: string;
  // text with a check: quote | order
  kind: string;
  // up to 12 characters: letters, digits, - / . _
  prefix: string;
  // 1..999,999,999; fixed once a number was handed out
  start_number: number;
  // server only: the last number handed out, null = none yet
  last_number: number | null;
  created_at: string;
  updated_at: string;
};
type NumberSequenceUpdate = {
  prefix?: string;
  start_number?: number;
};
// CAP-08 (migration lead_distribution): at most one row per organization; no row = round robin
export type LeadDistributionSettingsRow = {
  id: string;
  organization_id: string;
  // text with a check: round_robin | weighted | load
  method: string;
  // {user_id: 1..10}; a member not listed weighs 1
  weights: Json;
  created_at: string;
  updated_at: string;
};
type LeadDistributionSettingsWrite = {
  method?: string;
  weights?: Json;
};
// CAP-08: the first active matching rule (by position) sends a new lead to its team
export type LeadRoutingRuleRow = {
  id: string;
  organization_id: string;
  position: number;
  is_active: boolean;
  source_id: string | null;
  product_id: string | null;
  // follow-ups: a language (CONTACT_LOCALES) and a list field of leads with one of its options
  locale: string | null;
  field_key: string | null;
  field_value: string | null;
  // BRN-02: the lead's branch (removing the branch removes the rule)
  branch_id: string | null;
  // a team or one person, exactly one of the two
  team_id: string | null;
  user_id: string | null;
  created_at: string;
  updated_at: string;
};
type LeadRoutingRuleWrite = {
  position?: number;
  is_active?: boolean;
  source_id?: string | null;
  product_id?: string | null;
  locale?: string | null;
  field_key?: string | null;
  field_value?: string | null;
  branch_id?: string | null;
  team_id?: string | null;
  user_id?: string | null;
};
// TAX-02 follow-up (migration org_bank_details): owners and admins only
export type OrgBankDetailsRow = {
  id: string;
  organization_id: string;
  bank_name: string | null;
  bank_branch: string | null;
  bank_account: string | null;
  bank_account_name: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};
type OrgBankDetailsWrite = {
  bank_name?: string | null;
  bank_branch?: string | null;
  bank_account?: string | null;
  bank_account_name?: string | null;
};
// TAX-03 (migration vat_rates): platform table, read by every signed-in user, written by no client
export type VatRateRow = {
  id: string;
  effective_from: string;
  // basis points: 1800 = 18%
  rate_bp: number;
  note: string | null;
  // ADM-01: set when the platform owner removed the rate before its day; a cancelled row never counts
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
};
// DEAL-12 (migration deal_currency): platform table, read by every signed-in user, written only by platform_set_exchange_rate
export type ExchangeRateRow = {
  // USD | EUR | GBP (DEAL_FOREIGN_CURRENCIES)
  currency: string;
  rate_on: string;
  // shekels per one unit
  rate: number;
  // boi | manual
  source: string;
  created_at: string;
  updated_at: string;
};
// ADM-01 (migration platform_subprocessors): platform table, read and written by no client directly; platform staff
// read it through platform_list_subprocessors(), the public page through subprocessors_public_page() (service_role)
export type SubprocessorRow = {
  id: string;
  name: string;
  purpose: string;
  data_categories: string;
  location: string | null;
  website: string | null;
  effective_from: string;
  // the first day the entry no longer applies; null = no end
  ends_on: string | null;
  // set when the platform owner removed the entry before its day; never shown
  cancelled_at: string | null;
  created_at: string;
  updated_at: string;
};
type OrgDocumentSettingsWrite = {
  legal_form?: "individual" | "company" | "partnership" | "nonprofit" | "other" | null;
  vat_status?: "licensed" | "exempt" | "nonprofit" | "other" | null;
  vat_status_other?: string | null;
  other_charges_vat?: boolean | null;
  prices_include_vat?: boolean;
  quote_accept_deal?: "auto" | "ask" | "none";
  quick_sale_pipeline_id?: string | null;
  meeting_order_draft?: "button" | "auto";
  signature_reminder_days?: number;
  signature_customer_reminder?: boolean;
  quote_customer_reminder?: boolean;
  quote_accept_deposit_link?: boolean;
  contract_renewal_days?: number;
  collection_customer_reminder?: boolean;
  collection_customer_stages?: number[];
  document_delivery?: "system" | "provider";
  recurring_cycle_document?: "none" | "tax_invoice" | "proforma";
  payment_link_document?: "none" | "receipt" | "invoice_receipt";
  recurring_notice_days?: number;
  recurring_charge_customer_notice?: boolean;
  legal_name?: string | null;
  tax_id?: string | null;
  address_line?: string | null;
  city?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  email?: string | null;
};

// CAL-01 (meetings migration): a meeting and its team participants
export type MeetingType = "in_person" | "phone" | "video" | "other";
export type MeetingStatus = "planned" | "held" | "cancelled" | "no_show";

export type MeetingRow = {
  id: string;
  organization_id: string;
  // BRN-01: the branch (display only; removing the branch clears it)
  branch_id: string | null;
  title: string;
  meeting_type: string;
  starts_at: string;
  ends_at: string;
  location: string | null;
  video_url: string | null;
  description: string | null;
  status: string;
  outcome: string | null;
  owner_id: string | null;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  // CAL-06: minutes before the start that the team is reminded (5, 15, 30, 60, 1440); null = no reminder
  reminder_minutes: number | null;
  // CAL-08: the meeting type it was set from (meeting_types); null = none or deleted
  meeting_type_id: string | null;
  // CAL-09: the weekly series it belongs to and its place in it (1..52); null = a single meeting; insert only
  series_id: string | null;
  series_index: number | null;
  // CAL-10: free time before and after, copied from the type when booked (0..240); what conflicts check
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  // GAP-07: blocked time (set on insert only): no record, type, series, reminder or buffers; planned or cancelled only
  is_block: boolean;
  // CAL-12: server only; when a signed-in person last inserted, moved or changed the status of the meeting
  person_scheduled_at: string | null;
  // CAL-16: server only; the payment link of the booking's deposit
  deposit_link_id: string | null;
  // PKG-05: a class's capacity (2..500; null = an ordinary meeting); key group_classes to set or raise it
  capacity: number | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type MeetingInsert = {
  // BRN-01
  branch_id?: string | null;
  organization_id: string;
  title: string;
  meeting_type?: MeetingType;
  starts_at: string;
  ends_at: string;
  location?: string | null;
  video_url?: string | null;
  description?: string | null;
  status?: MeetingStatus;
  outcome?: string | null;
  owner_id?: string | null;
  lead_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
  reminder_minutes?: number | null;
  meeting_type_id?: string | null;
  series_id?: string | null;
  series_index?: number | null;
  // absent or null: the type's (trigger meetings_buffers)
  buffer_before_minutes?: number | null;
  buffer_after_minutes?: number | null;
  is_block?: boolean;
  // PKG-05
  capacity?: number | null;
};

export type MeetingUpdate = Partial<Omit<MeetingInsert, "organization_id" | "series_id" | "series_index" | "is_block">>;

// CAL-08: the kinds of meeting a business holds (migration meeting_types)
export type MeetingTypeRow = {
  id: string;
  organization_id: string;
  name: string;
  duration_minutes: number;
  // a MeetingType value, or null = not set
  meeting_format: string | null;
  location: string | null;
  product_id: string | null;
  buffer_before_minutes: number;
  buffer_after_minutes: number;
  // a palette key (stage-colors.ts), or null
  color: string | null;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type MeetingTypeInsert = {
  organization_id: string;
  name: string;
  duration_minutes?: number;
  meeting_format?: MeetingType | null;
  location?: string | null;
  product_id?: string | null;
  buffer_before_minutes?: number;
  buffer_after_minutes?: number;
  color?: string | null;
  position?: number;
  is_active?: boolean;
};

// CAL-17 (migration calendar_resources): rooms and equipment a meeting books
export type CalendarResourceKind = "room" | "equipment";
export type CalendarResourceRow = {
  id: string;
  organization_id: string;
  name: string;
  // a CalendarResourceKind (check constraint)
  kind: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};
export type CalendarResourceInsert = {
  organization_id: string;
  name: string;
  kind?: CalendarResourceKind;
  position?: number;
  is_active?: boolean;
};
export type MeetingResourceRow = {
  id: string;
  organization_id: string;
  meeting_id: string;
  resource_id: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// CAL-10 (migration 020120): public booking pages
export type BookingQuestion = { id: string; label: string; required: boolean };

// SEG-01 (migration 020150): segments of leads or contacts; a dynamic one keeps the list filter (LST-05), a static one has members
export type SegmentRow = {
  id: string;
  organization_id: string;
  object_type: string;
  kind: string;
  name: string;
  filter: Json | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type SegmentInsert = {
  organization_id: string;
  object_type: string;
  kind: string;
  name: string;
  filter?: Json | null;
};

// CMP-01 / MSG-08: a marketing campaign to a segment (status and approval are the server's)
export type CampaignRow = {
  id: string;
  organization_id: string;
  name: string;
  channel: string;
  segment_id: string | null;
  message_template_id: string | null;
  whatsapp_template_id: string | null;
  whatsapp_fields: string[] | null;
  scheduled_at: string | null;
  attribution_days: number;
  status: string;
  recipients_prepared_at: string | null;
  recipients_prepared_by: string | null;
  recipient_count: number;
  estimate: Json | null;
  approved_by: string | null;
  approved_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  last_batch_at: string | null;
  // CMP-05: the subject test (the settings are the draft's; the start and the winner are the server's)
  subject_b: string | null;
  ab_share: number;
  ab_wait_hours: number;
  ab_test_started_at: string | null;
  ab_winner: string | null;
  ab_decided_at: string | null;
  ab_decided_by: string | null;
  ab_decided_how: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CampaignWrite = {
  name?: string;
  channel?: string;
  segment_id?: string | null;
  message_template_id?: string | null;
  whatsapp_template_id?: string | null;
  whatsapp_fields?: string[] | null;
  scheduled_at?: string | null;
  attribution_days?: number;
  subject_b?: string | null;
  ab_share?: number;
  ab_wait_hours?: number;
};

export type CampaignInsert = CampaignWrite & { organization_id: string; name: string; channel: string };

// CMP-01: one lead or contact a campaign is for (written by the server only)
export type CampaignRecipientRow = {
  id: string;
  organization_id: string;
  campaign_id: string;
  lead_id: string | null;
  contact_id: string | null;
  status: string;
  skip_reason: string | null;
  job_id: string | null;
  queued_at: string | null;
  // CMP-05: the subject test's variant (a|b), null outside a test
  variant: string | null;
  created_at: string;
};

// CMP-04: a sequence of messages, tasks and waits (status and activation are the server's)
export type SequenceRow = {
  id: string;
  organization_id: string;
  name: string;
  object_type: string;
  steps: Json;
  stop_on_reply: boolean;
  stop_on_status: boolean;
  status: string;
  activated_at: string | null;
  activated_by: string | null;
  archived_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type SequenceWrite = {
  name?: string;
  steps?: Json;
  stop_on_reply?: boolean;
  stop_on_status?: boolean;
};

export type SequenceInsert = SequenceWrite & { organization_id: string; name: string; object_type: string };

// CMP-04: one record enrolled in a sequence (written by the server only)
export type SequenceEnrollmentRow = {
  id: string;
  organization_id: string;
  sequence_id: string;
  lead_id: string | null;
  contact_id: string | null;
  status: string;
  stop_reason: string | null;
  step_index: number;
  next_run_at: string;
  baseline_status_id: string | null;
  job_ids: string[];
  // review 4: server only; the message steps a pause refused, queued again on resume
  resend_steps: number[];
  enrolled_by: string | null;
  enrolled_at: string;
  ended_at: string | null;
  created_at: string;
};

// SEG-03: a campaign cost entered by hand (a source and/or a campaign name, a month's first day, agorot in ILS)
// ADS-02 .. ADS-04 (migration ad_platforms): the business's two switches (off by default; owners/admins write)
export type AdPlatformSettingsRow = {
  id: string;
  organization_id: string;
  conversions_on: boolean;
  spend_on: boolean;
  relevant_status_ids: string[];
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type AdPlatformSettingsWrite = { conversions_on?: boolean; spend_on?: boolean; relevant_status_ids?: string[] };

// ADS-02/03/05: which move sends which event to which platform (owners/admins write; platform, kind and target insert-only)
export type AdEventMappingRow = {
  id: string;
  organization_id: string;
  platform: string;
  trigger_kind: string;
  status_id: string | null;
  stage_id: string | null;
  event_name: string;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// ADS-04: the pulled spend per platform, campaign and day (server-written; read by those who may view costs)
export type AdSpendDayRow = {
  id: string;
  organization_id: string;
  platform: string;
  integration_id: string | null;
  account_ref: string | null;
  day: string;
  campaign_ref: string;
  campaign_name: string;
  cost_agorot: number;
  currency: string;
  created_at: string;
  updated_at: string;
};

export type CampaignCostRow = {
  id: string;
  organization_id: string;
  source_id: string | null;
  campaign: string | null;
  month: string;
  amount_agorot: number;
  amount_includes_vat: boolean;
  currency: string;
  note: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CampaignCostWrite = {
  source_id?: string | null;
  campaign?: string | null;
  month?: string;
  amount_agorot?: number;
  amount_includes_vat?: boolean;
  note?: string | null;
};

// EXP-01 (migration expenses): the expense categories, a managed list (seeded; owners/admins write)
export type ExpenseCategoryRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type ExpenseCategoryWrite = {
  name?: string;
  position?: number;
  is_active?: boolean;
};

// EXP-01 (migration expenses): one expense (read and written by the cost rights; receipts are files rows with expense_id)
export type ExpenseRow = {
  id: string;
  organization_id: string;
  spent_on: string;
  category_id: string | null;
  supplier_company_id: string | null;
  supplier_contact_id: string | null;
  supplier_name: string | null;
  // the amount paid, agorot, VAT included; vat_agorot is its VAT part (0 = none)
  amount_agorot: number;
  vat_agorot: number;
  currency: string;
  description: string | null;
  reference: string | null;
  deal_id: string | null;
  // PRJ-06: the project the expense belongs to
  project_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ExpenseWrite = {
  spent_on?: string;
  category_id?: string | null;
  supplier_company_id?: string | null;
  supplier_contact_id?: string | null;
  supplier_name?: string | null;
  amount_agorot?: number;
  vat_agorot?: number;
  description?: string | null;
  reference?: string | null;
  deal_id?: string | null;
  project_id?: string | null;
};

// LIB-01 (migration content_library): the content library's managed list of categories (seeded; owners/admins write)
export type LibraryCategoryRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type LibraryCategoryWrite = {
  name?: string;
  position?: number;
  is_active?: boolean;
};

export type LibraryItemKind = "link" | "file";

// LIB-01: an item of the content library: a https link or a file (its file is a files row with library_item_id)
export type LibraryItemRow = {
  id: string;
  organization_id: string;
  category_id: string | null;
  // "link" | "file" (LibraryItemKind; a check constraint in the database)
  kind: string;
  title: string;
  description: string | null;
  url: string | null;
  valid_from: string | null;
  valid_until: string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// LIB-02: a library item sent to one record by a personal tracked link (migration library_links). Written only by
// public.library_link_create / _revoke and the public page (views); read by whoever reads the record.
export type LibraryLinkRow = {
  id: string;
  organization_id: string;
  library_item_id: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
  revoked_by: string | null;
  first_viewed_at: string | null;
  last_viewed_at: string | null;
  view_count: number;
};

export type LibraryItemWrite = {
  category_id?: string | null;
  title?: string;
  description?: string | null;
  url?: string | null;
  valid_from?: string | null;
  valid_until?: string | null;
  is_active?: boolean;
};

export type SegmentMemberRow = {
  id: string;
  organization_id: string;
  segment_id: string;
  lead_id: string | null;
  contact_id: string | null;
  added_by: string | null;
  created_at: string;
};

export type SegmentMemberInsert = {
  organization_id: string;
  segment_id: string;
  lead_id?: string | null;
  contact_id?: string | null;
};

// BIZ-02: a rep's digital business card; token = its public link (/f/card/<token>); public_fields = what the card shows
export type BusinessCardField = "job_title" | "about" | "phone" | "email" | "whatsapp" | "website";
export type BusinessCardRow = {
  id: string;
  organization_id: string;
  user_id: string;
  token: string;
  is_active: boolean;
  job_title: string | null;
  about: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  public_fields: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type BusinessCardWrite = {
  is_active?: boolean;
  job_title?: string | null;
  about?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  public_fields?: string[];
};

// BIZ-05: a template of the form that fills an existing lead or contact (managed list, owners/admins write); fields = built-in
// keys or "cf:<key>" (src/features/prefill-links/fields.ts); key and draft_wording are server only
export type PrefillFormRow = {
  id: string;
  organization_id: string;
  name: string;
  record_type: string;
  title: string;
  intro: string | null;
  fields: string[];
  is_active: boolean;
  key: string | null;
  draft_wording: boolean;
  created_at: string;
  updated_at: string;
};

// BIZ-01: the business's public page (one per business, owners/admins only); token = its public link (/f/biz/<token>),
// made by the database; booking_page_ids = the booking pages it links to (the business's own, at most 20)
export type BusinessPageRow = {
  id: string;
  organization_id: string;
  token: string;
  is_active: boolean;
  about: string | null;
  show_phone: boolean;
  show_whatsapp: boolean;
  show_website: boolean;
  show_hours: boolean;
  show_form: boolean;
  booking_page_ids: string[];
  owner_user_id: string | null;
  team_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type BusinessPageWrite = {
  is_active?: boolean;
  about?: string | null;
  show_phone?: boolean;
  show_whatsapp?: boolean;
  show_website?: boolean;
  show_hours?: boolean;
  show_form?: boolean;
  booking_page_ids?: string[];
  owner_user_id?: string | null;
  team_id?: string | null;
};

// INT-02: a business's connection to a provider (owners/admins only). It holds no secret: secret_set_at /
// secret_key_version say only that an encrypted one is stored (app.integration_secrets). status pending | connected |
// disconnected | error; provider 'meta_lead_ads' (CAP-11, external_id = the Meta page id)
export type IntegrationRow = {
  id: string;
  organization_id: string;
  provider: string;
  external_id: string | null;
  name: string;
  status: string;
  config: Json;
  secret_set_at: string | null;
  secret_key_version: number | null;
  last_error_code: string | null;
  last_error_at: string | null;
  // CAP-11 review finding 1: server only; set by the first successful lead fetch with the connection's own token
  verified_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type IntegrationWrite = { name?: string; status?: string; config?: Json };

// INT-03: the sync log of a connection (owners/admins read; written only by the definer triggers on integrations and on
// the Meta arrivals). kind is a closed list; fetch outcomes are one line per connection, kind, code and business day (hits)
export type IntegrationEventRow = {
  id: string;
  organization_id: string;
  // null once the connection is deleted (owner (228) ב); connection_id keeps its id
  integration_id: string | null;
  connection_id: string;
  provider: string;
  // server only: when the connection was deleted; its lines are kept 12 months from then (owner (228) ב)
  connection_deleted_at: string | null;
  kind: string;
  code: string | null;
  day: string;
  hits: number;
  created_at: string;
  last_at: string;
};

// CAP-11: which Meta lead form of a page goes to whom (meta_form_id null = the page's default row, "every other form");
// each row owns an intake form of kind 'meta'. Owners/admins only
export type MetaLeadFormRow = {
  id: string;
  organization_id: string;
  integration_id: string;
  meta_form_id: string | null;
  name: string;
  assign_mode: string;
  owner_id: string | null;
  team_id: string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type MetaLeadFormWrite = { name?: string; assign_mode?: string; owner_id?: string | null; team_id?: string | null; is_active?: boolean };

// BIZ-03: a QR code that opens a form or a booking page (target_kind 'form' | 'booking'); token = its link (/f/q/<token>);
// an empty target = deleted
// SPD-07: a floating button for the business's own website; token = its public script (/f/w/<token>.js) and form
// (/f/widget/<token>); position 'left' | 'right'; assign_mode 'owner' | 'round_robin' (copied to its form)
// CMP-06: a landing page from a fixed template (owners/admins; the token is made by the server; the blocks checked by the database)
export type LandingPageRow = {
  id: string;
  organization_id: string;
  token: string;
  name: string;
  template: string;
  is_active: boolean;
  headline: string;
  subheadline: string | null;
  blocks: Json;
  button_label: string;
  thanks_text: string | null;
  show_phone: boolean;
  show_whatsapp: boolean;
  show_form: boolean;
  image_path: string | null;
  assign_mode: string;
  owner_id: string | null;
  team_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type LandingPageWrite = {
  name?: string;
  template?: string;
  is_active?: boolean;
  headline?: string;
  subheadline?: string | null;
  blocks?: Json;
  button_label?: string;
  thanks_text?: string | null;
  show_phone?: boolean;
  show_whatsapp?: boolean;
  show_form?: boolean;
  image_path?: string | null;
  assign_mode?: string;
  owner_id?: string | null;
  team_id?: string | null;
};

export type SiteWidgetRow = {
  id: string;
  organization_id: string;
  name: string;
  token: string;
  is_active: boolean;
  button_label: string;
  show_whatsapp: boolean;
  show_call: boolean;
  show_form: boolean;
  // ECM-03: the form is shown as a chat box; its message also goes to the conversation inbox
  chat_mode: boolean;
  phone: string | null;
  position: string;
  assign_mode: string;
  owner_id: string | null;
  team_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type SiteWidgetWrite = {
  name?: string;
  is_active?: boolean;
  button_label?: string;
  show_whatsapp?: boolean;
  show_call?: boolean;
  show_form?: boolean;
  chat_mode?: boolean;
  phone?: string | null;
  position?: string;
  assign_mode?: string;
  owner_id?: string | null;
  team_id?: string | null;
};

export type QrCodeRow = {
  id: string;
  organization_id: string;
  name: string;
  target_kind: string;
  form_id: string | null;
  booking_page_id: string | null;
  // BIZ-03: a rep's business card, or an https link (exactly one target column per kind)
  business_card_id: string | null;
  target_url: string | null;
  token: string;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type QrCodeWrite = {
  name?: string;
  target_kind?: string;
  form_id?: string | null;
  booking_page_id?: string | null;
  business_card_id?: string | null;
  target_url?: string | null;
  is_active?: boolean;
};

export type BookingPageRow = {
  id: string;
  organization_id: string;
  // BRN-02: meetings booked through the page get this branch
  branch_id: string | null;
  // the rep the page books with (null on a team page)
  user_id: string | null;
  // CAL-15: a team page (user_id null): the team's free reps, round robin
  team_id: string | null;
  // the secret link (server-made)
  token: string;
  title: string;
  intro: string | null;
  meeting_type_id: string | null;
  source_id: string | null;
  min_notice_minutes: number;
  max_days_ahead: number;
  slot_step_minutes: number;
  questions: Json;
  is_active: boolean;
  // CAL-10b: up to how many hours before the start the customer may cancel or change online (0..72)
  cancel_notice_hours: number;
  // CAL-16: the page takes waitlist requests (key booking_waitlist to switch on)
  waitlist_enabled: boolean;
  // CAL-16: a deposit with VAT in agorot (100..10,000,000), paid through a payment link; null = none
  deposit_agorot: number | null;
  // CAL-16 (owner (960) ב): hours after the booking before an unpaid deposit cancels it (1..168, default 24)
  deposit_cancel_hours: number;
  // TAX-06: ILS only, beside the deposit
  currency: string;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type BookingPageInsert = {
  organization_id: string;
  // BRN-02
  branch_id?: string | null;
  // exactly one of user_id and team_id (CAL-15); team_id is set on insert only
  user_id?: string | null;
  team_id?: string | null;
  title: string;
  intro?: string | null;
  meeting_type_id?: string | null;
  source_id?: string | null;
  min_notice_minutes?: number;
  max_days_ahead?: number;
  slot_step_minutes?: number;
  questions?: Json;
  is_active?: boolean;
  cancel_notice_hours?: number;
  waitlist_enabled?: boolean;
  deposit_agorot?: number | null;
  deposit_cancel_hours?: number;
};

// CAL-16: a lead or contact waiting for a day of a booking page (made by booking_submit; the page's managers close it)
export type BookingWaitlistEntryRow = {
  id: string;
  organization_id: string;
  page_id: string;
  wanted_on: string;
  lead_id: string | null;
  contact_id: string | null;
  // waiting | booked | removed
  status: string;
  meeting_id: string | null;
  closed_at: string | null;
  closed_by: string | null;
  created_at: string;
  updated_at: string;
};

// CAL-15 (owner (614) ב): a manager who takes themselves out of team booking pages, per business
export type BookingTeamOptoutRow = {
  id: string;
  organization_id: string;
  user_id: string;
  created_at: string;
};

export type BookingTeamOptoutInsert = {
  organization_id: string;
  user_id: string;
};

export type MeetingParticipantRow = {
  id: string;
  organization_id: string;
  meeting_id: string;
  user_id: string;
  created_by: string | null;
  created_at: string;
};

export type NotificationSettingsRow = {
  user_id: string;
  muted: string[];
  no_push: string[];
  // USR-11: quiet hours ("HH:MM:SS"), both null = off; the window may cross midnight
  quiet_from: string | null;
  quiet_until: string | null;
  updated_at: string;
};

export type PlanRow = {
  key: string;
  name_he: string;
  name_en: string;
  price_monthly_agorot: number;
  price_annual_agorot: number;
  limits: Json;
  features: Json;
  is_public: boolean;
  position: number;
  // migration plan_pricing: the price is per business or per user; hidden | coming_soon | available
  price_unit: string;
  availability: string;
};

export type PlanWaitlistRow = {
  id: string;
  organization_id: string;
  user_id: string;
  plan_key: string;
  created_at: string;
};

export type OrganizationRow = {
  id: string;
  name: string;
  slug: string;
  industry: string | null;
  team_size: string | null;
  phone: string | null;
  locale: string;
  timezone: string;
  currency: string;
  record_visibility: RecordVisibility;
  status: OrgStatus;
  // members must pass two-step verification (enforced in app.membership_role)
  require_mfa: boolean;
  // USR-03: next step of the setup wizard (1..4); null = finished, skipped, or an older organization
  setup_step: number | null;
  // FLD-04: logo object in the public bucket org-logos (<org id>/<uuid>) and main colour (#rrggbb)
  logo_path: string | null;
  brand_color: string | null;
  // FLD-05: industry templates applied (keys); written only by apply_industry_template()
  industry_templates: string[];
  // USR-04: when an owner or admin closed the setup checklist on the home page; null = shown
  setup_checklist_hidden_at: string | null;
  // MSG-02 (104) (migration service_message_send_rules): the business's website; its registered domain may appear in a
  // service message (owners/admins, column grant)
  website: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type ProfileRow = {
  id: string;
  email: string | null;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  locale: string;
  phone_e164: string | null;
  timezone: string | null;
  // USR-01: {"sun": [{"start": "08:00", "end": "12:00"}, ...], ...} (or one object per day, first version); see src/features/profile/working-hours.ts
  working_hours: Json | null;
  signature: string | null;
  // USR-07: null = by the device, else 'light' | 'dark'
  theme: string | null;
  // USR-12: the date of the newest "what's new" entry this person has seen; null = never opened
  whats_new_seen_on: string | null;
  // UX-05: when this person finished or skipped the first-visit tour; null = never seen
  guide_tour_seen_at: string | null;
  created_at: string;
  updated_at: string;
};

// USR-12: a support request sent from inside a business (migration support_requests). Status changes only through
// platform_* (ADM-05). Category mirrors SUPPORT_CATEGORIES in src/features/support-requests/categories.ts.
export type SupportRequestRow = {
  id: string;
  organization_id: string;
  user_id: string | null;
  // question | bug | billing | feature | other (a text check, not an enum)
  category: string;
  subject: string;
  message: string;
  page_path: string | null;
  // open | in_progress | closed
  status: string;
  status_changed_at: string | null;
  created_at: string;
  updated_at: string;
};

// IMP-04: a background import or full export ordered by a person (migration background_jobs). Only the person reads
// it; every column but the five insert columns is server-kept (trigger background_requests_new and the worker's calls).
export type BackgroundRequestRow = {
  id: string;
  organization_id: string;
  // import | export
  kind: string;
  created_by: string;
  // awaiting_file | queued | running | done | failed | cancelled
  status: string;
  entity_type: string | null;
  file_name: string | null;
  total_rows: number | null;
  // skip | update for an import (owner (163) ב), null for an export
  duplicate_mode: string | null;
  import_job_id: string | null;
  rows_done: number;
  counts: Json;
  result_message: string | null;
  source_path: string | null;
  file_path: string | null;
  file_expires_at: string | null;
  files_cleared_at: string | null;
  ordered_aal: string | null;
  ordered_session_id: string | null;
  queue_job_id: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
};

// FLD-10: a business's own words for contacts, leads and deals (migration org_terms); null = today's word.
// Keys mirror src/features/terminology/terms.ts.
export type OrgTermsRow = {
  id: string;
  organization_id: string;
  contact_term: string | null;
  lead_term: string | null;
  deal_term: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// LEAD-08: which modules a business uses (migration org_modules); no row = both on.
export type OrgModulesRow = {
  id: string;
  organization_id: string;
  leads_enabled: boolean;
  companies_enabled: boolean;
  // ORD-01: off by default; turned on only while the plan has the `orders` key
  orders_enabled: boolean;
  // ORD-01: when an owner or admin closed the one-time offer to switch orders on
  orders_offer_closed_at: string | null;
  // EXP-01: off by default; turned on only while the plan has the `expenses` key
  expenses_enabled: boolean;
  // PRJ-01: off by default; turned on only while the plan has the `projects` key
  projects_enabled: boolean;
  // TKT-01: off by default; turned on only while the plan has the `tickets` key
  tickets_enabled: boolean;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// CON-11: after how many months without a purchase a customer is dormant, then former (migration customer_status); no row = 6 and 18.
export type CustomerStatusSettingsRow = {
  id: string;
  organization_id: string;
  dormant_months: number;
  former_months: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// MSG-06: the business's sending hours to customers (migration message_sending_hours); no row = 08:00-20:00, rest days off.
export type OrgMessageSettingsRow = {
  id: string;
  organization_id: string;
  // "HH:MM:SS", whole minutes; window_until after window_from ("24:00:00" = midnight)
  window_from: string;
  window_until: string;
  // true: no sending on the business's rest days and holidays, and until 15:00 on a short working day
  skip_rest_days: boolean;
  // MSG-05: the business's monthly cap of marketing messages per channel, 0..10,000,000 (null = none)
  monthly_cap_email: number | null;
  monthly_cap_sms: number | null;
  monthly_cap_whatsapp: number | null;
  // CAL-12: the meeting messages to the customer, all off by default (a confirmation, 24 hours and an hour before)
  meeting_confirm: boolean;
  meeting_remind_day: boolean;
  meeting_remind_hour: boolean;
  // SPD-04 (259) א: a new web form starts with the instant reply on
  instant_reply_default: boolean;
  // EML-06, owner (782) א: open and click counts of customer emails, off by default (owners/admins)
  email_tracking: boolean;
  // owner (817) ב: customers' email replies are also forwarded to the rep's own mailbox (on by default; owners/admins)
  email_reply_forward: boolean;
  // CMP-03 (1028) א: count clicks in campaign emails on links to the business's own website domain (owners/admins)
  campaign_click_site: boolean;
  // CMP-03 (1028) א: up to 20 exact https links whose clicks in campaign emails are counted (owners/admins)
  campaign_click_links: string[];
  // WA-07 (1025) א: the automatic WhatsApp reply outside working hours (off by default; owners/admins), its text (null = the
  // DRAFT default) and its routing menu (0..5 options, {label, team_id | user_id})
  whatsapp_auto_reply: boolean;
  whatsapp_auto_reply_text: string | null;
  whatsapp_auto_reply_menu: Json;
  // SMS-01: the sender the customer's phone shows (app.sms_sender_name_ok); null = the platform account's default
  sms_sender_name: string | null;
  // SMS-01b (server only): the business phone verified by a code, and the platform's approval of a letter name
  sms_sender_verified_phone: string | null;
  sms_sender_verified_at: string | null;
  sms_sender_approved_at: string | null;
  // server only, and not selected by clients (column grants)
  sms_sender_approved_by: string | null;
  // SMS-01b: when the platform rejected the letter name (server only); a new name clears it
  sms_sender_rejected_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// PKG-03: the business's punch card alert numbers (migration punch_card_alerts); no row = the defaults (2 entries, 14 days).
export type PunchCardAlertSettingsRow = {
  id: string;
  organization_id: string;
  low_entries: number;
  expiry_days: number;
  // PKG-03 (owner (127)-(129)): the customer's service message beside the rep's alert; off by default
  customer_messages: boolean;
  // PKG-06 (151): both = the service recipient and the payer; payer = the payer only
  notices_to: string;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// DOC-16: the invoice provider connection's sync log (migration invoice_provider_events); server writes only
export type InvoiceProviderEventRow = {
  id: string;
  organization_id: string;
  provider: string;
  kind: string;
  code: string | null;
  day: string;
  hits: number;
  created_at: string;
  last_at: string;
};

// DOC-11: documents the invoice provider holds that matched no customer, waiting "to assign" (migration
// invoice_document_pulls); server writes only
export type InvoiceDocumentInboxRow = {
  id: string;
  organization_id: string;
  provider: string;
  provider_document_id: string;
  doc_type: string;
  number: string;
  doc_date: string;
  due_date: string | null;
  amount_agorot: number;
  net_agorot: number | null;
  vat_agorot: number | null;
  vat_rate_bp: number | null;
  allocation_number: string | null;
  currency: string;
  customer_name: string | null;
  customer_tax_id: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_phone_e164: string | null;
  pull_id: string | null;
  status: string;
  dismiss_reason: string | null;
  document_id: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  details_cleared_at: string | null;
  created_at: string;
  updated_at: string;
};

// DOC-05: the business's invoice provider (server-kept) and its issue defaults (migration invoice_provider_settings).
export type InvoiceProviderSettingsRow = {
  id: string;
  organization_id: string;
  // server only: the provider code, connected | disconnected, and the last connection check
  provider: string | null;
  status: string;
  connected_at: string | null;
  connected_by: string | null;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  // tax_invoice | tax_invoice_receipt | receipt | proforma
  default_doc_type: string;
  // he | en
  locale: string;
  provider_sends_email: boolean;
  created_at: string;
  updated_at: string;
};

// MNY-04 (285) ג: a switch and a threshold per anomaly alert (migration anomaly_alert_settings); no row = every alert on.
export type AnomalyAlertSettingsRow = {
  id: string;
  organization_id: string;
  lead_drop_on: boolean;
  lead_drop_percent: number;
  idle_rep_on: boolean;
  idle_rep_days: number;
  quiet_form_on: boolean;
  quiet_form_min_inquiries: number;
  campaign_jump_on: boolean;
  campaign_jump_percent: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// RET-02: the business's review requests (migration review_requests); no row = off. No filter by satisfaction.
export type ReviewRequestSettingsRow = {
  id: string;
  organization_id: string;
  enabled: boolean;
  // the review link, any https link (app.review_url_ok = the QR link rule); required while enabled
  review_url: string | null;
  on_deal_won: boolean;
  on_meeting_held: boolean;
  // whole days after the event's day in the business's zone, 0..30
  delay_days: number;
  // server only: when the requests were last switched on
  enabled_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

type AnomalyAlertSettingsValues = {
  lead_drop_on?: boolean;
  lead_drop_percent?: number;
  idle_rep_on?: boolean;
  idle_rep_days?: number;
  quiet_form_on?: boolean;
  quiet_form_min_inquiries?: number;
  campaign_jump_on?: boolean;
  campaign_jump_percent?: number;
};

// HEB-09: the business's pause of automatic sending to customers (migration customer_sending_pause); no row = not paused.
export type OrgSendingPausesRow = {
  id: string;
  organization_id: string;
  paused: boolean;
  // required while paused (1..500), null otherwise (check constraint)
  reason: string | null;
  // server-kept by app.org_sending_pauses_stamp
  paused_at: string | null;
  paused_by: string | null;
  resumed_at: string | null;
  resumed_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// USR-15: the business's sign-in hours (migration sign_in_hours); no row or null hours = no restriction.
// hours: CAP-09's weekly hours shape (WorkingHours), at least one day
export type OrgSignInHoursRow = {
  id: string;
  organization_id: string;
  hours: Json | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// PRK-06: the business's privacy officer (migration privacy_officer); no row = none. No data rights.
// AI-01: the business's AI switch (migration ai_foundation); off by default, no row = off
export type AiSettingsRow = {
  id: string;
  organization_id: string;
  enabled: boolean;
  // AI-04: the tone of AI message drafts (migration ai_tone; check constraint formal|friendly|brief = AI_TONES); null = none
  tone: string | null;
  // AI-04 (698 ג): the business's own voice, 1..300 characters, no control characters (migration ai_tone_note); null = none
  tone_note: string | null;
  // AIX-05 (1141 ב): what AI reply drafts may answer from, 1..2000 characters, no control or bidi characters (migration ai_reply_draft); null = none
  knowledge_text: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// AI-02: one row per AI action (migration ai_foundation); never prompt or output text; server writes only
export type AiUsageOutcome = "pending" | "ok" | "refused" | "provider_error" | "timeout" | "not_sent";
export type AiUsageLogRow = {
  id: string;
  organization_id: string;
  user_id: string | null;
  action: string;
  credits: number;
  month: string;
  // one of AiUsageOutcome (a check constraint, not an enum)
  outcome: string;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  credits_returned: boolean;
  // owner (691) א: the text sent was cut to its newest 3,000 words
  input_trimmed: boolean;
  // review M1: the answer stopped at the provider's max_tokens
  output_cut: boolean;
  // review H1: the SHA-256 of the one-time finish token; no client select grant (never read by the app)
  finish_token_sha256: string | null;
  created_at: string;
  finished_at: string | null;
  // AUT-14: an automation's AI step (no user; counted in the automations' own cap)
  by_automation: boolean;
  // BIL-13 (021622): where the action was paid from
  paid_from: string;
};

// RET-04: a customer's referral code on a public web form
export type ReferralLinkRow = {
  id: string;
  organization_id: string;
  contact_id: string;
  form_id: string | null;
  code: string;
  created_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  created_at: string;
  updated_at: string;
};

// RET-03: one row per business
export type NpsSettingsRow = {
  id: string;
  organization_id: string;
  enabled: boolean;
  interval_months: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// RET-03: a contact's recommendation score (0..10); recorder and source are the server's
export type NpsResponseRow = {
  id: string;
  organization_id: string;
  contact_id: string;
  score: number;
  responded_on: string;
  // manual | survey
  source: string;
  recorded_by: string | null;
  created_at: string;
  updated_at: string;
};

// RET-03 follow-up (owner (976) ב): the customer's optional comment on an answer, apart from the score (never audited)
export type NpsResponseCommentRow = {
  id: string;
  organization_id: string;
  response_id: string;
  comment: string;
  created_at: string;
};

export type OrgPrivacySettingsRow = {
  id: string;
  organization_id: string;
  // an active member of the business; cleared when they are suspended or leave
  privacy_officer_id: string | null;
  // PRV-05: sensitive information mode (server only, through public.sensitive_mode_set)
  sensitive_mode: boolean;
  sensitive_mode_at: string | null;
  sensitive_mode_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// PRV-05: who viewed which record (one row per person, record, kind and UTC hour; ids and counts only). Written by the
// server only (public.record_view_log); read by owners and admins.
export type RecordViewKind = "card" | "file" | "over_cap" | "api" | "email_forward";
export type RecordViewRow = {
  id: string;
  organization_id: string;
  user_id: string;
  // lead | contact | company | deal (null only on an over_cap row)
  entity_type: string | null;
  entity_id: string | null;
  // card | file | over_cap | api | email_forward (RecordViewKind)
  kind: string;
  hour: string;
  first_at: string;
  last_at: string;
  views: number;
  support: boolean;
  created_at: string;
};

export type PrivacyRequestType = "access" | "correction" | "erasure";
export type PrivacyRequestStatus = "new" | "verifying" | "in_progress" | "done" | "refused";
export type PrivacyVerifyMethod = "id_document" | "known_details" | "signed_form" | "other";

// PRK-02: a data-subject request from the business's public privacy page (owners/admins only; server-written)
export type PrivacyRequestRow = {
  id: string;
  organization_id: string;
  // PrivacyRequestType (text with a check constraint)
  request_type: string;
  // null once a privacy erasure of the linked record emptied it
  requester_name: string | null;
  // email | phone
  contact_kind: string;
  contact_value: string | null;
  details: string | null;
  // PrivacyRequestStatus
  status: string;
  received_at: string;
  target_date: string;
  // PrivacyVerifyMethod
  verify_method: string | null;
  verify_note: string | null;
  verified_at: string | null;
  verified_by: string | null;
  refusal_reason: string | null;
  lead_id: string | null;
  contact_id: string | null;
  // every lead / contact the request was ever linked to (kept for a later privacy erasure)
  former_lead_ids: string[];
  former_contact_ids: string[];
  closed_at: string | null;
  closed_by: string | null;
  erased_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // PRK-02 (76) א: the retention job emptied the details (12 months after closing, or after receipt); server only
  erased_by_retention: boolean;
};

export type MembershipRow = {
  id: string;
  organization_id: string;
  user_id: string;
  role: MembershipRole;
  seat_type: SeatType;
  status: MembershipStatus;
  is_available: boolean;
  // round-robin memory, written only by the database
  last_lead_assigned_at: string | null;
  // PRM-03: the custom role that narrows this member's built-in role; written only by set_member_custom_role()
  custom_role_id: string | null;
  created_at: string;
  updated_at: string;
};

// PRM-03: a custom role (migration custom_roles), cloned from base_role and only narrowing it. scopes = the matrix
// (src/features/custom-roles/matrix.ts), denied = PRM-01 keys taken away.
export type CustomRoleRow = {
  id: string;
  organization_id: string;
  name: string;
  base_role: MembershipRole;
  scopes: Json;
  denied: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// PRM-04: one rule of one pipeline (migration pipeline_access): a subject (role | custom_role | user) and a level.
export type PipelineAccessRow = {
  id: string;
  organization_id: string;
  pipeline_id: string;
  subject_kind: string;
  role: MembershipRole | null;
  custom_role_id: string | null;
  user_id: string | null;
  level: string;
  created_at: string;
  updated_at: string;
};

// REC-12: one record shared with one member (migration record_shares); exactly one of the four record ids.
export type RecordShareRow = {
  id: string;
  organization_id: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  user_id: string;
  level: string;
  ends_on: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// CHN-03: the business's accountant (migration accountant_access); written only through accountant_access_* definers.
export type AccountantAccessRow = {
  id: string;
  organization_id: string;
  email: string;
  user_id: string | null;
  invited_by: string | null;
  invited_at: string;
  invite_expires_at: string;
  accepted_at: string | null;
  // the account that accepted, as it was then (server only)
  accepted_email: string | null;
  accepted_name: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_reason: string | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
};

// API-01: an API key of one member (migration api_keys); the secret's hash is in app.api_key_secrets only, never here.
export type ApiKeyRow = {
  id: string;
  organization_id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  read_only: boolean;
  objects: string[];
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  revoked_reason: string | null;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// GAP-07 (owner (825) א): a person's external ICS calendar (migration external_calendars). Only its person reads the row; the
// address is ciphertext in app.external_calendar_secrets only; everything but label and is_active is the server's.
export type ExternalCalendarRow = {
  id: string;
  organization_id: string;
  user_id: string;
  label: string;
  url_host: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  job_id: string | null;
  queued_at: string | null;
  last_pulled_at: string | null;
  last_ok_at: string | null;
  last_error_code: string | null;
  failing_since: string | null;
  fail_count: number;
  notified_on: string | null;
  events: Json;
  event_count: number;
  truncated: boolean;
  // 021634 (876) ב: events skipped because their time zone could not be worked out; (874) ב: the stale notice
  unread_events: number;
  stale_notified_at: string | null;
};

// API-04: an outgoing webhook of the business (migration outgoing_webhooks); its secret is ciphertext in app.webhook_secrets only.
export type WebhookRow = {
  id: string;
  organization_id: string;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  disabled_at: string | null;
  disabled_reason: string | null;
  failing_since: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  secret_hint: string;
  secret_set_at: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// API-04: one delivery of an event to a webhook (server-written; ids and codes only).
export type WebhookDeliveryRow = {
  id: string;
  organization_id: string;
  webhook_id: string;
  event_type: string;
  record_type: string | null;
  record_id: string | null;
  occurred_at: string;
  status: string;
  attempts: number;
  last_attempt_at: string | null;
  next_attempt_at: string | null;
  last_status_code: number | null;
  last_error_code: string | null;
  finished_at: string | null;
  job_id: string | null;
  sending_lease: string | null;
  // owner (650) א: user | automation | api (null on a test), and the API key's id for api
  source: string | null;
  api_key_id: string | null;
  created_at: string;
  // AUT-09: the rule and the run of an automation step's delivery (event automation.step only)
  automation_id: string | null;
  run_id: string | null;
};

export type TeamRow = {
  id: string;
  organization_id: string;
  name: string;
  parent_team_id: string | null;
  created_at: string;
  updated_at: string;
};

export type TeamMemberRow = {
  organization_id: string;
  team_id: string;
  user_id: string;
  is_manager: boolean;
  // CAP-06: the team the user's records join when they sit in several teams
  is_primary: boolean;
  created_at: string;
};

export type InvitationRow = {
  id: string;
  organization_id: string;
  email: string;
  role: MembershipRole;
  token_hash: string;
  invited_by: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type SubscriptionRow = {
  organization_id: string;
  plan_key: string;
  status: SubscriptionStatus;
  billing_cycle: BillingCycle;
  seats: number | null;
  trial_ends_at: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  limit_overrides: Json;
  feature_overrides: Json;
  provider: string | null;
  provider_customer_ref: string | null;
  provider_subscription_ref: string | null;
  created_at: string;
  updated_at: string;
};

export type PipelineRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_default: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  // PRM-04: restricted by its rules (server only; set by the first rule, cleared by pipeline_access_open)
  access_restricted: boolean;
};

export type StageRow = {
  id: string;
  organization_id: string;
  pipeline_id: string;
  name: string;
  position: number;
  kind: StageKind;
  probability: number;
  color: string | null;
  rot_days: number | null;
  // DEAL-05: built-in deal fields required to enter the stage (amount | expected_close_date | contact_id)
  required_fields: string[];
  created_at: string;
  updated_at: string;
};

export type LeadStatusRow = {
  id: string;
  organization_id: string;
  name: string;
  kind: LeadStatusKind;
  position: number;
  color: string | null;
  is_default: boolean;
  created_at: string;
  updated_at: string;
};

export type LeadSourceRow = {
  id: string;
  organization_id: string;
  name: string;
  kind: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// LEAD-03: the reasons an organization offers for "not relevant" (migration disqualify_reasons)
export type DisqualifyReasonRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// WA-01: the organization's WhatsApp text templates (migration whatsapp_templates).
// kind is set by the seed only ('meeting_reminder' on the default reminder template; 'collection_reminder', COL-04).
export type WhatsappTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  body: string;
  position: number;
  kind: string | null;
  created_at: string;
  updated_at: string;
};

// MSG-02: the business's shared message templates (migration message_templates). channel, message_type and locale are
// closed lists (MESSAGE_CHANNELS, MESSAGE_TYPES, CONTACT_LOCALES); subject only on email.
export type MessageTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  channel: string;
  message_type: string;
  subject: string | null;
  body: string;
  locale: string;
  is_active: boolean;
  // PKG-03: server only; marks the seeded templates the punch card alert job (and CAL-12's meeting messages) send from
  notice_kind: string | null;
  // CAL-12 (owner (182)): server only; the default wording version the template was seeded with, null once a person edits it
  wording_version: string | null;
  // CMP-05: a marketing email template's blocks (the body is their text), null otherwise
  email_blocks: Json | null;
  created_at: string;
  updated_at: string;
};

// SGN-01: the business's document templates (migration document_templates). kind and record_type are closed lists
// (DOCUMENT_KINDS, DOCUMENT_RECORD_TYPES); body is REC-04's cleaned Markdown; draft_wording is server only.
export type DocumentTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  kind: string;
  record_type: string;
  body: string;
  is_active: boolean;
  draft_wording: boolean;
  // server only: the seed's marker of a default (its kind code), null on a person's template
  key: string | null;
  // SGN-04 (migration contract_renewals): months a signed document is valid when signed (1..120, null = none)
  default_validity_months: number | null;
  // SGN-05 (migration signature_signer_fields): the fields the signer fills in (owners and admins write; the database judges them)
  signer_fields: Json;
  created_at: string;
  updated_at: string;
};

// CMS-01 / CMS-02 (migration commissions): a commission plan. basis won_deal | document | payment; kind percent_revenue
// (rate_bp) | percent_profit (rate_bp, won deals) | fixed_per_deal (fixed_agorot, won deals) | tiers ([{from_agorot, rate_bp}])
export type CommissionPlanRow = {
  id: string;
  organization_id: string;
  name: string;
  basis: string;
  kind: string;
  rate_bp: number | null;
  fixed_agorot: number | null;
  tiers: Json | null;
  currency: string;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// CMS-01: a rate per product or category inside a percent plan of won deals (exactly one of the two)
export type CommissionPlanRuleRow = {
  id: string;
  organization_id: string;
  plan_id: string;
  product_id: string | null;
  category_id: string | null;
  rate_bp: number;
  created_at: string;
  updated_at: string;
};

// CMS-01: the plan a person is on (one per person)
export type CommissionPlanMemberRow = {
  id: string;
  organization_id: string;
  plan_id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
};

// CMS-03: a person's share of a deal's commission (basis points); the rest goes to the deal's owner
export type CommissionSplitRow = {
  id: string;
  organization_id: string;
  deal_id: string;
  user_id: string;
  share_bp: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// CMS-04 (migration commission_statements): an approved, locked monthly statement. Clients select only these columns;
// the lines, the offsets and the plan come through public.commission_statement.
export type CommissionStatementRow = {
  id: string;
  organization_id: string;
  user_id: string;
  month: string;
  // no client select grant on these three (the plan, lines and offsets); read through public.commission_statement
  plan_snapshot: Json;
  // the shares each deal of the month had when approved (offsets of the month are judged with them)
  deal_shares: Json;
  items: Json;
  adjustments: Json;
  items_agorot: number;
  adjustments_agorot: number;
  total_agorot: number;
  currency: string;
  approved_by: string | null;
  approved_at: string;
  created_at: string;
  updated_at: string;
};

// BRN-01: a branch of the business (migration branches); display only, no rights. working_hours = CAP-09's shape.
export type BranchRow = {
  id: string;
  organization_id: string;
  name: string;
  address: string | null;
  phone: string | null;
  working_hours: Json | null;
  contact_user_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// APR-01 / DSC-02: an approval rule (migration approvals). kind quote_discount (threshold_bp) | quote_amount | credit_amount (credit_approvals)
// (threshold_agorot); requester_roles ⊆ admin|manager|member; approver_kind team_manager | role (approver_role) | user.
export type ApprovalRuleRow = {
  id: string;
  organization_id: string;
  kind: string;
  threshold_bp: number | null;
  threshold_agorot: number | null;
  currency: string;
  requester_roles: string[];
  approver_kind: string;
  approver_role: string | null;
  approver_user_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// APR-02: an approval request for a quote (written only by the approval RPCs)
export type ApprovalRequestRow = {
  id: string;
  organization_id: string;
  subject_type: string;
  // exactly one of the four, by subject_type (owner (572) ב, (575) ב; migration approvals_orders_deals)
  quote_id: string | null;
  order_id: string | null;
  deal_id: string | null;
  price_list_id: string | null;
  requested_by: string | null;
  requester_role: string | null;
  fingerprint: string;
  discount_bp: number | null;
  amount_agorot: number | null;
  currency: string;
  steps: Json;
  status: string;
  note: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
  // ANS-644: a deal request for a customer change, {contact_id, company_id} (server only; migration deal_customer_approval)
  customer_change: Json | null;
  // review H1: the customer a deal request was judged for, {contact_id, company_id} (server only)
  deal_customer: Json | null;
  // APR-01 credits (migration credit_approvals): a credit request's original document, else its customer; and its spending
  credit_document_id: string | null;
  credit_deal_id: string | null;
  credit_contact_id: string | null;
  credit_company_id: string | null;
  used_at: string | null;
  used_document_id: string | null;
  used_issue_request_id: string | null;
  credit_total_agorot: number | null;
};

// PRJ-01: a stage of projects (the board's columns; migration projects). kind open | done; color a palette key or null.
export type ProjectStageRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  kind: string;
  color: string | null;
  // PRJ-01 owner (933) ב (migration project_template_stages): the template whose own board holds it; null = the business-wide
  // board (set on insert only)
  template_id: string | null;
  created_at: string;
  updated_at: string;
};

// PRJ-01: a project template; tasks = [{title, days, owner: project|deal|<member id>, type: todo|call|meeting}]
export type ProjectTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  stage_id: string | null;
  due_days: number | null;
  tasks: Json;
  auto_on_won: boolean;
  auto_pipeline_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// FSM-01: an asset installed at a customer (migration field_service). Rights follow its contact, else company, else deal.
// former_contact_id / former_company_id are server only (kept when that record is purged, for the privacy erasure).
export type AssetRow = {
  id: string;
  organization_id: string;
  name: string;
  product_id: string | null;
  serial_number: string | null;
  installed_on: string | null;
  address: string | null;
  warranty_ends_on: string | null;
  notes: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  former_contact_id: string | null;
  former_company_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type AssetInsert = {
  organization_id: string;
  name: string;
  product_id?: string | null;
  serial_number?: string | null;
  installed_on?: string | null;
  address?: string | null;
  warranty_ends_on?: string | null;
  notes?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
};

// FSM-02: the types of service calls (a managed list; migration service_calls)
export type ServiceCallTypeRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// FSM-02: a service call. completed_at, former_contact_id and former_company_id are server only; source is insert only.
export type ServiceCallRow = {
  id: string;
  organization_id: string;
  type_id: string | null;
  asset_id: string | null;
  technician_id: string | null;
  window_start: string | null;
  window_end: string | null;
  // checked text (ServiceCallStatus / manual|ticket|deal); the app narrows them
  status: string;
  description: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  ticket_id: string | null;
  source: string;
  completed_at: string | null;
  former_contact_id: string | null;
  former_company_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ServiceCallInsert = {
  organization_id: string;
  type_id?: string | null;
  asset_id?: string | null;
  technician_id?: string | null;
  window_start?: string | null;
  window_end?: string | null;
  status?: string;
  description?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
  ticket_id?: string | null;
  source?: string;
};

// PRJ-01: a project (rights follow deals: owner, team, role). completed_at and template_applied_at are server only.
export type ProjectRow = {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  deal_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  stage_id: string;
  template_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  start_date: string;
  due_date: string | null;
  completed_at: string | null;
  template_applied_at: string | null;
  // PRJ-06: the budget (hours, money before VAT) and the project's price for an hour
  budget_hours: number | null;
  budget_agorot: number | null;
  hourly_rate_agorot: number | null;
  currency: string;
  // PRJ-07: the status update written for the customer (shown on the secret link) and when it was written (server only)
  customer_status_note: string | null;
  customer_status_note_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectInsert = {
  organization_id: string;
  name: string;
  description?: string | null;
  deal_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  stage_id?: string;
  template_id?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  start_date?: string;
  due_date?: string | null;
  budget_hours?: number | null;
  budget_agorot?: number | null;
  hourly_rate_agorot?: number | null;
};

// PRJ-02: a line of a project's timeline (written only by the server)
export type ProjectEventRow = {
  id: string;
  organization_id: string;
  project_id: string;
  kind: string;
  actor_id: string | null;
  detail: Json;
  created_at: string;
};

// PRJ-04: hours of a person on a project or task; running_since set (and minutes null) while a stopwatch runs
export type TimeEntryRow = {
  id: string;
  organization_id: string;
  user_id: string | null;
  project_id: string | null;
  task_id: string | null;
  entry_date: string;
  minutes: number | null;
  running_since: string | null;
  description: string | null;
  billable: boolean;
  // PRJ-05: the order line that billed it (server only; cleared when the draft line or order is deleted)
  billed_order_line_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type TimeEntryInsert = {
  organization_id: string;
  user_id: string;
  project_id?: string | null;
  task_id?: string | null;
  entry_date?: string;
  minutes?: number | null;
  running_since?: string | null;
  description?: string | null;
  billable?: boolean;
};

// PRJ-05 (1019) ב: an employee's hourly price from a day on (owners and admins only; prices the billed hours of that day)
export type MemberHourlyRateRow = {
  id: string;
  organization_id: string;
  user_id: string;
  rate_agorot: number;
  currency: string;
  effective_from: string;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type MemberHourlyRateInsert = {
  organization_id: string;
  user_id: string;
  rate_agorot: number;
  effective_from: string;
};

// BRN-01: a member's default branch (one row per member)
export type MemberDefaultBranchRow = {
  id: string;
  organization_id: string;
  user_id: string;
  branch_id: string;
  created_at: string;
  updated_at: string;
};

// FLD-11: a validation rule (migration validation_rules). object_type is fixed after insert; conditions = 1..5 parts
// {field, op, value?} (src/features/validation-rules/rules.ts); message 1..200, one line.
export type ValidationRuleRow = {
  id: string;
  organization_id: string;
  object_type: string;
  conditions: Json;
  message: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// CON-02: the contact and company types an organization offers (migration record_types)
export type RecordTypeObject = "contact" | "company";
export type RecordTypeOptionRow = {
  id: string;
  organization_id: string;
  // text with a check constraint: 'contact' | 'company' (RecordTypeObject)
  object_type: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type TagRow = {
  id: string;
  organization_id: string;
  name: string;
  color: string | null;
  created_by: string | null;
  created_at: string;
};

export type FieldDefinitionRow = {
  id: string;
  organization_id: string;
  object_type: string;
  key: string;
  label: string;
  field_type: string;
  options: Json;
  is_required: boolean;
  is_active: boolean;
  help_text: string | null;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  is_unique: boolean;
  is_read_only: boolean;
  default_value: Json | null;
  condition: Json | null;
  // server only (FLD-09 part B): set by the pipeline cleanup, cleared by trigger field_definitions_condition_mark
  condition_removed_at: string | null;
  // FLD-06: a status field's {option: palette key}; '{}' for every other type (check field_definitions_option_colors_check)
  option_colors: Json;
  // FLD-06 part B: a record_link field's target type (lead|contact|company|deal); null for every other type; never changed
  link_target: string | null;
  // PRK-01: null | personal | sensitive (check field_definitions_privacy_class_check); information only
  privacy_class: string | null;
  // FLD-12: a formula, rollup or autonumber field's settings (app.field_definitions_computed_check); null for every other type
  computed: Json | null;
  // FLD-13: the custom object type of a field whose object_type is 'custom:<id>' (server-derived from object_type)
  custom_object_type_id: string | null;
};

// FLD-13 (migration custom_objects): an object type the business defines; owners and admins write (column grants)
export type CustomObjectTypeRow = {
  id: string;
  organization_id: string;
  name_singular: string;
  name_plural: string;
  icon: string | null;
  is_active: boolean;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
export type CustomObjectTypeInsert = {
  organization_id: string;
  name_singular: string;
  name_plural: string;
  icon?: string | null;
  is_active?: boolean;
  position?: number;
};

// FLD-13: a record of a custom object type; rights follow its deal, else its contact, else its owner and team
export type CustomObjectRecordRow = {
  id: string;
  organization_id: string;
  object_type_id: string;
  title: string;
  custom_fields: Json;
  contact_id: string | null;
  deal_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};
export type CustomObjectRecordInsert = {
  organization_id: string;
  object_type_id: string;
  title: string;
  custom_fields?: Json;
  contact_id?: string | null;
  deal_id?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
};

export type SavedViewRow = {
  id: string;
  organization_id: string;
  object_type: string;
  name: string;
  config: Json;
  scope: ViewScope;
  owner_id: string;
  team_id: string | null;
  created_at: string;
  updated_at: string;
};

// BIZ-02: "card" is the "leave details" form of a business card (not a web form; made by the card)
export type FormKind = "form" | "webhook" | "card";
export type AssignMode = "owner" | "round_robin";

export type FormRow = {
  id: string;
  organization_id: string;
  // BRN-02: a new lead from the form gets this branch
  branch_id: string | null;
  kind: string;
  name: string;
  // forms: public id in the embed code; webhooks: the secret in the URL
  token: string;
  title: string | null;
  intro: string | null;
  submit_label: string | null;
  success_message: string | null;
  redirect_url: string | null;
  fields: Json;
  source_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  assign_mode: string;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // CAP-05: WhatsApp button on the thank-you state; phone null = the business phone
  whatsapp_button: boolean;
  whatsapp_phone: string | null;
  whatsapp_text: string | null;
  // SPD-05: the hosted form asks when to call back; the choice creates a call task
  callback_choice: boolean;
  // SPD-05: slots switched off on this form, by start hour ('09', '12', '15', '18')
  callback_slots_off: string[];
  // CON-10: the hosted form asks how the person likes to be contacted
  channel_choice: boolean;
  // CAP-08: the hosted form asks the person's preferred language
  locale_choice: boolean;
  // SPD-04: an instant automatic reply to the address typed in each submission (web forms; owners/admins)
  instant_reply: boolean;
  // TKT-02: each inquiry also opens a support ticket (web forms; owners/admins; the tickets key to switch on)
  opens_ticket: boolean;
  // LEAD-04 / CAP-08: the hosted form asks for a requested product; which ones (null = every offerable product)
  product_choice: boolean;
  product_ids: string[] | null;
  product_category_ids: string[] | null;
  // CAP-07 / CNS-04: channels (email | sms | whatsapp) the web form shows an unticked marketing-consent box for
  marketing_consent_channels: string[];
  // BIZ-02: the business card this form belongs to (kind 'card' only; made and changed by the card's triggers)
  business_card_id: string | null;
  // SPD-07: the site widget this form belongs to (kind 'widget' only; made and changed by the widget's triggers)
  site_widget_id: string | null;
  // CAP-11: the Meta form row this form belongs to (kind 'meta' only; made and changed by that row's triggers)
  meta_lead_form_id: string | null;
  // BIZ-01: the business page this form belongs to (kind 'page' only; made by the page's trigger)
  business_page_id: string | null;
  // CAP-13: the Google Ads or TikTok connection this form belongs to (kinds 'google_ads' | 'tiktok' only; made with it)
  ad_lead_integration_id: string | null;
  // CMP-06: the landing page this form belongs to (kind 'landing' only; made and changed by the page's triggers)
  landing_page_id: string | null;
};

export type FormSubmissionRow = {
  id: string;
  organization_id: string;
  form_id: string | null;
  form_name: string | null;
  form_deleted_at: string | null;
  status: string;
  lead_id: string | null;
  payload: Json;
  ip_hash: string | null;
  user_agent: string | null;
  created_at: string;
};

export type AutomationRow = {
  id: string;
  organization_id: string;
  name: string;
  template_key: string | null;
  is_active: boolean;
  entity_type: string;
  trigger_type: string;
  trigger_config: Json;
  conditions: Json;
  actions: Json;
  created_by: string | null;
  // PRM-01: the last person who changed the rule (app.touch_row; not client-writable)
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // RET-01 (64) ג: the day a customer_dormant rule was switched on (server only, set by trigger)
  dormant_from: string | null;
  // and the dormant months in force that day (server only, set by the same trigger)
  dormant_from_months: number | null;
};

export type AutomationRunRow = {
  id: string;
  organization_id: string;
  automation_id: string;
  entity_type: string;
  entity_id: string;
  run_key: string;
  status: string;
  steps: Json;
  created_at: string;
  // AUT-06: retries of the failed steps (server-written)
  retry_count: number;
  next_retry_at: string | null;
  retry_note: string | null;
  // what the run saw, kept for the event check before a retry (server-written)
  event_facts: Json | null;
  // AUT-12: the rule ids of the chain that led to the run, this run's rule last (server-written)
  chain: Json | null;
  // AUT-11: the version of the rule the run ran (server-written)
  version_no: number | null;
  // (883) ב: none | payment_link | recurring_charge | chain, the service-only rule decided when the run started (server-written)
  service_only: string | null;
};

export type NotificationRow = {
  id: string;
  organization_id: string;
  user_id: string;
  // one of NOTIFICATION_KINDS (src/features/notifications/settings.ts) or system; checked by notifications_kinds
  type: string;
  title: string;
  body: string | null;
  entity_type: string | null;
  entity_id: string | null;
  read_at: string | null;
  // set by the push dispatcher
  pushed_at: string | null;
  // USR-11: server only; the phone push waits until then (the user's quiet hours)
  push_after: string | null;
  created_at: string;
};

export type ImportEntity = "lead" | "contact" | "company" | "product" | "deal" | "task";
export type DuplicateMode = "skip" | "update" | "create";
export type ImportStatus = "running" | "done" | "failed" | "undone";

export type ImportJobRow = {
  id: string;
  organization_id: string;
  // ImportEntity (text + check constraint)
  entity_type: string;
  file_name: string;
  // DuplicateMode
  duplicate_mode: string;
  // ImportStatus
  status: string;
  total_rows: number;
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  undone_at: string | null;
  // CON-09: the file's company column was mapped, so new contacts are not linked by email domain
  maps_company: boolean;
  // CNS-05: the importer's declaration of where the file's marketing consents came from (both or neither)
  consent_method: string | null;
  consent_note: string | null;
  // CNS-06: consents of the import kept out because the address is blocked or opted out (server only)
  consents_locked: number;
  // CNS-06: false on jobs made before consents_locked was counted (20261006021025): unknown, not 0 (server only)
  consents_locked_counted: boolean;
};

export type SupportAccessGrantRow = {
  id: string;
  organization_id: string;
  granted_by: string | null;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type FileRow = {
  id: string;
  organization_id: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  name: string;
  mime_type: string;
  size_bytes: number;
  storage_path: string;
  uploaded_by: string | null;
  created_at: string;
  // REC-07: the timeline entry it is attached to, and the earlier version it replaces (both set once, on insert)
  activity_id: string | null;
  previous_id: string | null;
  // DOC-01 follow-up (migration document_files): the recorded document it belongs to instead of a record (PDF or image; the
  // server links it to the document's latest file)
  accounting_document_id: string | null;
  // PAY-01 follow-up (migration payment_files): the recorded payment it belongs to instead (PDF or image; linked the same way)
  payment_id: string | null;
  // FXS-07: set (server only) while a person's upload waits for confirm_file_upload(); null = confirmed or made by the server
  unconfirmed_since: string | null;
  upload_checked_at: string | null;
  // FLD-06 part B: the file field (custom field key) of its record this file was uploaded for; null = a plain record file
  custom_field_key: string | null;
  // QUO-06 (migration quote_pdfs): the sent quote whose PDF this is (one per quote, kept, never deleted)
  quote_id: string | null;
  // QUO-06 follow-up (migration quote_pdf_server): the SHA-256 (hex) of a quote PDF's bytes, server-written; every serving
  // compares the bytes with it. Null on every other file (and on a quote PDF kept before the fingerprint existed)
  sha256: string | null;
  // ORD-05 PDF (migration order_pdfs): the numbered order whose PDF this is (one per order, written by the server, kept)
  order_id: string | null;
  // ORD-05 PDF versions (migration order_pdf_versions): the orders.pdf_content_changed_at its render read (server only)
  order_content_stamp: string | null;
  // QUO-09 signed PDF (migration quote_signed_pdf): true on the accepted quote's signed PDF (a newer version after the PDF as
  // sent, or the quote's first file); null on every other file. Server only
  quote_signed: boolean | null;
  // LIB-01 (migration content_library): the content library's file item this file is (one per item); null on every other file
  library_item_id: string | null;
  // SGN-02 (migration signature_documents): the signed document whose PDF this is (one per document, written by the server,
  // read by owners and admins only); null on every other file
  signature_document_id: string | null;
  // HEB-07 owner (690) ב (migration pdf_locale_stored): the language a quote, order or signed-document PDF was made in
  // ('he' | 'en'; server only, written by the PDF writers; null = made before it, read as Hebrew)
  pdf_locale: string | null;
  // EXP-01 (migration expenses): the expense whose receipt this is; null on every other file
  expense_id: string | null;
  // PRJ-02 owner (936) ב (migration project_files): the project whose own file this is; null on every other file
  project_id: string | null;
  // PRD-01 follow-up (migration product_images): the product whose image this is; null on every other file
  product_id: string | null;
};

// REC-03 (migration 0104): one row per user and followed record; user_id comes from the session
// CON-03: further contacts on a deal, each with an optional role (DEAL_CONTACT_ROLES)
export type DealContactRow = {
  organization_id: string;
  deal_id: string;
  contact_id: string;
  // the old code (decision_maker…); kept and read as a fallback while role_id is empty
  role: string | null;
  // CON-03 follow-up: the role picked from the organization's list (deal_contact_roles)
  role_id: string | null;
  created_at: string;
};

export type RecordFollowerRow = {
  id: string;
  organization_id: string;
  user_id: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  created_at: string;
};

export type PlatformRole = "owner" | "support" | "finance" | "readonly";

export type AuditLogRow = {
  id: number;
  organization_id: string;
  actor_id: string | null;
  // insert | update | delete | trash | restore | support_open
  action: string;
  entity_type: string;
  entity_id: string | null;
  // update: { field: { old, new } }   delete: the full old row
  changes: Json;
  created_at: string;
};

export type PushSubscriptionRow = {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_agent: string | null;
  created_at: string;
  last_used_at: string | null;
};

export type CompanyRow = {
  id: string;
  organization_id: string;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id: string | null;
  name: string;
  tax_id: string | null;
  company_type: string | null;
  // CON-02: from record_type_options; company_type is the older free text
  type_id: string | null;
  industry: string | null;
  size: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  phone_e164: string | null;
  address_line: string | null;
  city: string | null;
  postal_code: string | null;
  country: string;
  parent_company_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  tag_ids: string[];
  custom_fields: Json;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  // set when the record was created by an import (undo moves these to the recycle bin)
  import_job_id: string | null;
  // GAP-12: the creation date in the system the record was imported from
  original_created_on: string | null;
  // CON-08 (migration billing_details): billing details; payment_terms is PaymentTermsKind
  // (src/features/billing/terms.ts) with payment_days for net / eom; price_list_id -> price_lists
  billing_name: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  billing_email: string | null;
  payment_terms: string | null;
  payment_days: number | null;
  price_list_id: string | null;
  // CON-09: true = matched only by its own website or email, not by its contacts' domain; null = on
  contact_domain_off: boolean | null;
};

export type CompanyInsert = {
  organization_id: string;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id?: string | null;
  import_job_id?: string | null;
  // GAP-12: written by an import only
  original_created_on?: string | null;
  name: string;
  tax_id?: string | null;
  company_type?: string | null;
  type_id?: string | null;
  industry?: string | null;
  size?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  address_line?: string | null;
  city?: string | null;
  postal_code?: string | null;
  country?: string;
  parent_company_id?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  tag_ids?: string[];
  custom_fields?: Json;
  deleted_at?: string | null;
  // CON-08
  billing_name?: string | null;
  billing_address?: string | null;
  shipping_address?: string | null;
  billing_email?: string | null;
  payment_terms?: string | null;
  payment_days?: number | null;
  price_list_id?: string | null;
  // CON-09: only true or null
  contact_domain_off?: true | null;
};

export type ContactRow = {
  id: string;
  organization_id: string;
  first_name: string | null;
  last_name: string | null;
  // generated column: first_name + ' ' + last_name, null when both are empty
  full_name: string | null;
  email: string | null;
  phone: string | null;
  phone_e164: string | null;
  job_title: string | null;
  contact_type: string | null;
  // CON-02: from record_type_options; contact_type is the older free text
  type_id: string | null;
  company_id: string | null;
  // CON-09: the email domain the database linked the company by (server only; cleared when company_id changes)
  company_matched_domain: string | null;
  // CON-09: exact | parent | contacts, how that link was made (server only; cleared with it)
  company_match_kind: string | null;
  source_id: string | null;
  // SEG-02: the first source's campaign and UTM (from conversion or the first automatic inquiry) and the last source; server only
  campaign: string | null;
  utm: Json | null;
  last_source_id: string | null;
  last_campaign: string | null;
  last_utm: Json | null;
  last_source_at: string | null;
  address_line: string | null;
  city: string | null;
  birth_date: string | null;
  // CON-10: null or ContactLocale / ContactChannel (src/features/contacts/preferences.ts), check constraints
  preferred_locale: string | null;
  // HEB-01: null | male | female | unknown (GENDERS in src/features/gender/gender.ts), check constraint
  gender: string | null;
  preferred_channel: string | null;
  // CON-10: form | manual, null while the channel is empty (server only, app.preferred_channel_source())
  preferred_channel_source: string | null;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id: string | null;
  // RET-04: the referral link a server-made record came through (server only)
  referral_link_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  tag_ids: string[];
  custom_fields: Json;
  last_contacted_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  // set when the record was created by an import (undo moves these to the recycle bin)
  import_job_id: string | null;
  // GAP-12: the creation date in the system the record was imported from
  original_created_on: string | null;
  // CON-01: the type of the primary phone and email (null when cleared or not said)
  // text columns with a check constraint: ContactPhoneType / ContactEmailType
  phone_type: string | null;
  email_type: string | null;
  // CON-08 (migration billing_details): billing details; payment_terms is PaymentTermsKind
  // (src/features/billing/terms.ts) with payment_days for net / eom; price_list_id -> price_lists
  billing_name: string | null;
  billing_tax_id: string | null;
  billing_address: string | null;
  shipping_address: string | null;
  billing_email: string | null;
  payment_terms: string | null;
  payment_days: number | null;
  price_list_id: string | null;
};

// CON-01: further phones and emails of a contact; the primary ones stay on the contact row
export type ContactPhoneType = "mobile" | "work" | "home" | "other";
export type ContactEmailType = "work" | "home" | "other";
// CON-05: a contact's link to a company, with the role there; is_primary mirrors contacts.company_id (server-set)
export type ContactCompanyRow = {
  id: string;
  organization_id: string;
  contact_id: string;
  company_id: string;
  title: string | null;
  is_primary: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ContactChannelRow = {
  id: string;
  organization_id: string;
  contact_id: string;
  // "phone" | "email"; label is a ContactPhoneType (an email's: ContactEmailType)
  kind: string;
  label: string;
  // as typed (an email lower-cased); value_e164 is a phone's normalized number, set by trigger
  value: string;
  value_e164: string | null;
  position: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ConsentRow = {
  id: string;
  organization_id: string;
  // orders rows that share a timestamp (the latest per channel is the current state)
  seq: number;
  // exactly one while the record exists; both null after it is purged (subject_* keep its id)
  lead_id: string | null;
  contact_id: string | null;
  // "lead" | "contact" and the record's id, set by trigger
  subject_type: string;
  subject_id: string;
  // ConsentChannel, ConsentState, ConsentSource (src/features/consents/model.ts)
  channel: string;
  state: string;
  source: string;
  wording: string | null;
  // CAP-07 / CNS-04: the version of a server writer's wording (the public form's DRAFT); null for a person's entry
  wording_version: string | null;
  method: string | null;
  // HMAC-SHA256 (key app.settings consent_hash_key) of the organization, kind and the record's
  // address at the time, set by trigger; null while the key is missing (filled later by the backfill).
  // Clients may not select it (column grants); compare through consent_current().current_address
  address_hash: string | null;
  // 1 = HMAC-SHA256 keyed with consent_hash_key; a new key or method gets another version
  hash_version: number;
  // a copy made by the lead's conversion (LEAD-07): the lead's entry
  copied_from: string | null;
  // CNS-05: the import that wrote the entry (server only)
  import_job_id: string | null;
  // CNS-05 undo: on a cancelling entry (state unknown, source import), the import entry it ends (server only)
  cancels: string | null;
  // an owner's or admin's manual lift of an opt-out: LiftMethod (src/features/consents/model.ts) and a note
  lift_method: string | null;
  lift_note: string | null;
  recorded_by: string | null;
  created_at: string;
};

export type ContactInsert = {
  organization_id: string;
  import_job_id?: string | null;
  // GAP-12: written by an import only
  original_created_on?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  phone_type?: ContactPhoneType | null;
  email_type?: ContactEmailType | null;
  job_title?: string | null;
  contact_type?: string | null;
  type_id?: string | null;
  company_id?: string | null;
  source_id?: string | null;
  address_line?: string | null;
  city?: string | null;
  birth_date?: string | null;
  // CON-10
  preferred_locale?: string | null;
  // HEB-01: null | male | female | unknown (GENDERS in src/features/gender/gender.ts), check constraint
  gender?: string | null;
  preferred_channel?: string | null;
  // API-02
  external_id?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  tag_ids?: string[];
  custom_fields?: Json;
  last_contacted_at?: string | null;
  deleted_at?: string | null;
  // CON-08
  billing_name?: string | null;
  billing_tax_id?: string | null;
  billing_address?: string | null;
  shipping_address?: string | null;
  billing_email?: string | null;
  payment_terms?: string | null;
  payment_days?: number | null;
  price_list_id?: string | null;
};

export type LeadRow = {
  id: string;
  organization_id: string;
  // BRN-01: the branch (display only; removing the branch clears it)
  branch_id: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  phone_e164: string | null;
  company_name: string | null;
  job_title: string | null;
  status_id: string;
  source_id: string | null;
  campaign: string | null;
  utm: Json;
  score: number;
  budget_agorot: number | null;
  // TAX-06 (migration money_currency): the currency of budget_agorot; 'ILS' only for now
  currency: string;
  message: string | null;
  disqualify_reason: string | null;
  owner_id: string | null;
  team_id: string | null;
  tag_ids: string[];
  custom_fields: Json;
  first_contacted_at: string | null;
  last_contacted_at: string | null;
  converted_at: string | null;
  converted_contact_id: string | null;
  converted_company_id: string | null;
  converted_deal_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  // set when the record was created by an import (undo moves these to the recycle bin)
  import_job_id: string | null;
  // GAP-12: the creation date in the system the record was imported from
  original_created_on: string | null;
  // CAP-02 / ADS-01: set by the lead intake only (no client grant); first touch, never overwritten
  referrer_url: string | null;
  landing_url: string | null;
  gclid: string | null;
  fbclid: string | null;
  ctwa_clid: string | null;
  meta_lead_id: string | null;
  // CAP-13: the Google Ads and TikTok lead ids, unique per business (server only)
  google_lead_id: string | null;
  tiktok_lead_id: string | null;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id: string | null;
  // RET-04: the referral link a server-made record came through (server only)
  referral_link_id: string | null;
  // SPD-01: when someone pressed "I took it" (take_lead() only; cleared when the owner changes)
  taken_at: string | null;
  // LEAD-04: the product the lead asked about (public.products); a person may pick only an offerable one
  requested_product_id: string | null;
  // CON-10: null or ContactChannel (src/features/contacts/preferences.ts); its source is form | manual (server only)
  preferred_channel: string | null;
  preferred_channel_source: string | null;
  // CAP-08: null or ContactLocale (check constraint), copied to the contact on conversion when empty
  preferred_locale: string | null;
  // HEB-01: null | male | female | unknown (GENDERS in src/features/gender/gender.ts), check constraint
  gender: string | null;
  // SEG-02: the latest automatic inquiry (form, card, widget, booking page); server only. source_id/campaign/utm are the
  // first source, locked once set (DQL-04, owners/admins change it)
  last_source_id: string | null;
  last_campaign: string | null;
  last_utm: Json | null;
  last_source_at: string | null;
};

export type LeadInsert = {
  // BRN-01
  branch_id?: string | null;
  organization_id: string;
  import_job_id?: string | null;
  // GAP-12: written by an import only
  original_created_on?: string | null;
  status_id: string;
  full_name?: string | null;
  email?: string | null;
  phone?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  source_id?: string | null;
  campaign?: string | null;
  utm?: Json;
  // score: server-only since LEAD-05 (set by trigger leads_zz_score)
  budget_agorot?: number | null;
  currency?: "ILS";
  message?: string | null;
  disqualify_reason?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  tag_ids?: string[];
  custom_fields?: Json;
  first_contacted_at?: string | null;
  last_contacted_at?: string | null;
  deleted_at?: string | null;
  requested_product_id?: string | null;
  // CON-10
  preferred_channel?: string | null;
  // CAP-08: he | ar | en | ru | am | fr | es (CONTACT_LOCALES)
  preferred_locale?: string | null;
  // HEB-01: null | male | female | unknown (GENDERS in src/features/gender/gender.ts), check constraint
  gender?: string | null;
  // API-02
  external_id?: string | null;
};

// DEAL-03: the reasons an organization offers when a deal is lost (migration deal_loss_reasons)
// CON-03 follow-up: the roles a contact may have on a deal, a managed list per organization; key is server-only
// CON-06: a type of relation between two contacts (managed list); "A <name> B", "B <reverse_name ?? name> A"
// TASK-06: the steps inside a task (rights follow the task); done_at / done_by are set by trigger
export type TaskChecklistItemRow = {
  id: string;
  organization_id: string;
  task_id: string;
  title: string;
  done: boolean;
  done_at: string | null;
  done_by: string | null;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// PLB-01: the checklist items of an open stage (members read, owners/admins write)
export type StageChecklistItemRow = {
  id: string;
  organization_id: string;
  stage_id: string;
  label: string;
  is_required: boolean;
  position: number;
  created_at: string;
  updated_at: string;
};

// PLB-01: one ticked item of a deal (who and when are the server's)
export type DealStageCheckRow = {
  id: string;
  organization_id: string;
  deal_id: string;
  item_id: string;
  checked_by: string | null;
  created_at: string;
};

// PLB-02: a call script or an objection answer (none = every stage)
export type CallScriptRow = {
  id: string;
  organization_id: string;
  stage_id: string | null;
  kind: string;
  title: string;
  body: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// TASK-06: a managed list of named step lists
export type ChecklistTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  steps: string[];
  position: number;
  created_at: string;
  updated_at: string;
};

export type ContactRelationTypeRow = {
  id: string;
  organization_id: string;
  name: string;
  reverse_name: string | null;
  // server-only: the seeded default ('spouse' | 'family' | 'parent' | 'referral'); the referrals report counts 'referral'
  key: string | null;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// CON-06: a relation between two contacts of the same business; the first side is a contact or a referring lead
export type ContactRelationRow = {
  id: string;
  organization_id: string;
  contact_id: string | null;
  lead_id: string | null;
  related_contact_id: string;
  type_id: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// TASK-08: the business's activity and task types (one list); base_type is fixed once inserted
export type ActivityTypeRow = {
  id: string;
  organization_id: string;
  base_type: string;
  name: string;
  icon: string | null;
  key: string | null;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type DealContactRoleRow = {
  id: string;
  organization_id: string;
  name: string;
  key: string | null;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type DealLossReasonRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

// PRD-04: product categories (two levels: parent_id null = a top category) and units of measure (migration product_lists)
export type ProductCategoryRow = {
  id: string;
  organization_id: string;
  parent_id: string | null;
  name: string;
  position: number;
  created_at: string;
  updated_at: string;
};

export type ProductUnitRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  created_at: string;
  updated_at: string;
};

// PL-01: further price lists (migration price_lists). The default price list is the product's own price.
// valid_from / valid_to are calendar dates (inclusive, both optional).
export type PriceListRow = {
  id: string;
  organization_id: string;
  name: string;
  valid_from: string | null;
  valid_to: string | null;
  is_active: boolean;
  // owner, 13 October 2026: one VAT mode for every price in the list; starts from the business's setting
  // (trigger price_lists_vat) and is locked once the list has lines (hint price_lists:vat_locked)
  prices_include_vat: boolean;
  // owner (575) ב: who last changed the list's pricing (server only); a list last changed by an owner or admin needs no
  // approval (migration approvals_orders_deals)
  pricing_changed_by: string | null;
  pricing_changed_role: string | null;
  pricing_changed_at: string | null;
  created_at: string;
  updated_at: string;
};

// PL-02: a price list line (migration price_list_lines): a fixed price (typed with its mode, like a product's price)
// or a discount in basis points off the product's own price, from min_quantity (0 = any quantity).
// price_includes_vat is the list's prices_include_vat for a fixed price, false for a discount (set by trigger).
export type PriceListLineRow = {
  id: string;
  organization_id: string;
  price_list_id: string;
  product_id: string;
  min_quantity: number;
  price_agorot: number | null;
  price_includes_vat: boolean;
  discount_bp: number | null;
  currency: string;
  created_at: string;
  updated_at: string;
  // owner (575) ב, review item 2: who last changed the line's pricing (server only)
  pricing_changed_by: string | null;
  pricing_changed_role: string | null;
  pricing_changed_at: string | null;
};

// QUO-05: the design of quotes, one row per business (migration quote_design).
export type QuoteDesignDbRow = {
  id: string;
  organization_id: string;
  header_text: string | null;
  footer_text: string | null;
  show_logo: boolean;
  show_business_details: boolean;
  // TAX-02: show the bank details stored on a sent quote / a numbered order (a switch each)
  show_bank_details_quote: boolean;
  show_bank_details_order: boolean;
  // BAL-04: show the business's current bank details on the customer's statement page
  show_bank_details_statement: boolean;
  accent_color: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

type QuoteDesignWrite = {
  header_text?: string | null;
  footer_text?: string | null;
  show_logo?: boolean;
  show_business_details?: boolean;
  show_bank_details_quote?: boolean;
  show_bank_details_order?: boolean;
  show_bank_details_statement?: boolean;
  accent_color?: string | null;
};

// QUO-04: a quote saved as a template (migration quote_templates). created_by is set by app.touch_row.
export type QuoteTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  notes: string | null;
  terms: string | null;
  prices_include_vat: boolean;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// QUO-04: a line of a template. unit_price_agorot null = the product's automatic price when the template is used.
export type QuoteTemplateLineRow = {
  id: string;
  organization_id: string;
  template_id: string;
  position: number;
  kind: string;
  product_id: string | null;
  name: string;
  description: string | null;
  quantity: number;
  unit_price_agorot: number | null;
  discount_bp: number | null;
  discount_agorot: number | null;
  vat_exempt: boolean;
  billing: string;
  is_optional: boolean;
  optional_selected: boolean;
  currency: string;
  created_at: string;
  updated_at: string;
};

type QuoteTemplateLineWrite = {
  position?: number;
  name?: string;
  description?: string | null;
  quantity?: number;
  unit_price_agorot?: number | null;
  discount_bp?: number | null;
  discount_agorot?: number | null;
  vat_exempt?: boolean;
  billing?: string;
  is_optional?: boolean;
  optional_selected?: boolean;
};

// QUO-01, QUO-02: a quote made from a deal or a contact (migration quotes). status is server-only (draft until
// QUO-07 sends it); quote_date, owner_id, vat_rate_bp and every *_agorot total are set by trigger quotes_check.
export type QuoteRow = {
  id: string;
  organization_id: string;
  // DSC-03: the coupon the document discount came from (server only)
  coupon_id: string | null;
  title: string;
  status: string;
  deal_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  owner_id: string | null;
  quote_date: string;
  valid_until: string | null;
  prices_include_vat: boolean;
  no_vat_reason: string | null;
  no_vat_note: string | null;
  discount_bp: number | null;
  discount_agorot: number | null;
  notes: string | null;
  terms: string | null;
  vat_rate_bp: number | null;
  subtotal_agorot: number;
  discount_total_agorot: number;
  net_total_agorot: number;
  vat_agorot: number;
  total_agorot: number;
  // QUO-07: server-only; set by public.quote_send and by the purge of the quote's deal or contact
  number: number | null;
  number_display: string | null;
  sent_at: string | null;
  customer_name: string | null;
  customer_contact_name: string | null;
  former_deal_id: string | null;
  former_contact_id: string | null;
  customer_deleted_at: string | null;
  // QUO-12: the quote this one is a newer version of (server-only, set by public.quote_new_version)
  previous_id: string | null;
  // GAP-10: the accepted quote this one adds to (server-only, set by public.quote_new_addendum and copied by quote_new_version)
  addendum_of: string | null;
  // QUO-11 (owner, 19 October 2026): an accepted quote cancelled by an owner or admin, with the reason (server-only)
  cancelled_from: string | null;
  cancel_reason: string | null;
  // TAX-02: app.document_bank_snapshot() taken when the quote was sent (server-only, never changed afterwards)
  bank_details: Json | null;
  // QUO-21 (migration quote_alternatives): the names of the quote's 2..3 alternatives, in order (null = none)
  alternative_names: string[] | null;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// ORD-01 / ORD-03 / ORD-02's status (migration orders). A draft has no number; numbered orders keep their lines and amounts.
export type OrderStatus = "draft" | "new" | "in_progress" | "partly_delivered" | "delivered" | "cancelled";
export type OrderRow = {
  id: string;
  organization_id: string;
  // DSC-03: the coupon the document discount came from (server only)
  coupon_id: string | null;
  status: string;
  source: string;
  number: number | null;
  number_display: string | null;
  quote_id: string | null;
  original_order_id: string | null;
  deal_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  delivery_contact_id: string | null;
  owner_id: string | null;
  order_date: string;
  delivery_date: string | null;
  shipping_address: string | null;
  notes: string | null;
  prices_include_vat: boolean;
  no_vat_reason: string | null;
  no_vat_note: string | null;
  discount_bp: number | null;
  discount_agorot: number | null;
  vat_rate_bp: number | null;
  subtotal_agorot: number;
  discount_total_agorot: number;
  net_total_agorot: number;
  vat_agorot: number;
  total_agorot: number;
  currency: string;
  customer_name: string | null;
  confirmed_at: string | null;
  cancelled_at: string | null;
  former_deal_id: string | null;
  former_contact_id: string | null;
  former_company_id: string | null;
  customer_deleted_at: string | null;
  // TAX-02: app.document_bank_snapshot() taken when the order got its number (server-only, never changed afterwards)
  bank_details: Json | null;
  // ORD-05 PDF versions (migration order_pdf_versions): when a numbered order's delivery date, shipping address or notes last
  // changed (server only); a stored PDF older than it is followed by a new version
  pdf_content_changed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
type OrderWrite = {
  contact_id?: string | null;
  company_id?: string | null;
  delivery_contact_id?: string | null;
  delivery_date?: string | null;
  shipping_address?: string | null;
  notes?: string | null;
  prices_include_vat?: boolean;
  no_vat_reason?: string | null;
  no_vat_note?: string | null;
  discount_bp?: number | null;
  discount_agorot?: number | null;
};

export type OrderLineRow = {
  id: string;
  organization_id: string;
  order_id: string;
  position: number;
  kind: string;
  product_id: string | null;
  name: string;
  description: string | null;
  unit_name: string | null;
  quantity: number;
  unit_price_agorot: number;
  discount_bp: number | null;
  discount_agorot: number | null;
  vat_exempt: boolean;
  billing: string;
  price_source: string;
  // the customer's price list that set the price (PL-03); its name stays when the list is deleted
  price_list_id: string | null;
  price_list_name: string | null;
  // PL-04 (owner (914) א): the special price a 'customer_price' line was priced by (null after a copy or its removal)
  customer_price_id: string | null;
  total_agorot: number;
  currency: string;
  // PRD-09: single | itemised on a bundle line (null on any other line); the bundle's parts when the line was added
  bundle_display: string | null;
  bundle_items: Json | null;
  // PKG-06: the service recipient of a punch card line (null = the payer)
  recipient_contact_id: string | null;
  // PKG-06 (owner (156) א): the recipient's name as sent (server only), and whose name it is (erasure finds it)
  recipient_name: string | null;
  recipient_named_contact_id: string | null;
  created_at: string;
  updated_at: string;
};
type OrderLineWrite = {
  position?: number;
  name?: string;
  description?: string | null;
  quantity?: number;
  unit_price_agorot?: number;
  discount_bp?: number | null;
  discount_agorot?: number | null;
  vat_exempt?: boolean;
  billing?: string;
  price_source?: string;
  price_list_id?: string | null;
  customer_price_id?: string | null;
  bundle_display?: string | null;
  recipient_contact_id?: string | null;
};

// GAP-09: a step of a quote's payment schedule (migration quote_payment_schedule). A date or a milestone at least;
// percent_bp 1..10000, the steps of a quote never pass 100% and add up to exactly 100% when it is sent.
export type QuotePaymentStepRow = {
  id: string;
  organization_id: string;
  quote_id: string;
  position: number;
  name: string;
  percent_bp: number;
  due_date: string | null;
  milestone: string | null;
  created_at: string;
  updated_at: string;
};

// PAY-01: a payment received, recorded on a deal or a contact (migration payments). Never deleted; cancelled with a reason.
// COL-05: "לא למכור עד הסדרת חוב" on a contact or a company (migration customer_holds). Lifted, never deleted.
export type CustomerHoldRow = {
  id: string;
  organization_id: string;
  contact_id: string | null;
  company_id: string | null;
  reason: string;
  created_by: string | null;
  cleared_at: string | null;
  cleared_by: string | null;
  created_at: string;
  updated_at: string;
};

// PL-04: a special price for a customer (contact or company) on one product (migration customer_prices).
export type CustomerPriceRow = {
  id: string;
  organization_id: string;
  product_id: string;
  contact_id: string | null;
  company_id: string | null;
  price_agorot: number;
  price_includes_vat: boolean;
  valid_from: string | null;
  valid_to: string | null;
  note: string | null;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // server-only: the role and time of the person who last set the price, its VAT mode or its dates (review of (914))
  written_by_role: string | null;
  written_at: string | null;
};
type CustomerPriceWrite = {
  price_agorot?: number;
  price_includes_vat?: boolean;
  valid_from?: string | null;
  valid_to?: string | null;
  note?: string | null;
};

// DSC-03: a business's coupon / discount code (migration coupons): a document discount of one kind
export type CouponRow = {
  id: string;
  organization_id: string;
  code: string;
  name: string;
  discount_bp: number | null;
  discount_agorot: number | null;
  valid_from: string | null;
  valid_to: string | null;
  max_uses: number | null;
  is_active: boolean;
  note: string | null;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
type CouponWrite = {
  name?: string;
  discount_bp?: number | null;
  discount_agorot?: number | null;
  valid_from?: string | null;
  valid_to?: string | null;
  max_uses?: number | null;
  is_active?: boolean;
  note?: string | null;
};

// COL-03: a payment promise on an open debt document: the promised date and a collection note (migration payment_promises).
// SUB-01..05: a customer's recurring billing (migration recurring_billing)
export type RecurringBillingRow = {
  id: string;
  organization_id: string;
  // exactly one: a contact or a company
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  name: string;
  cycle: string;
  start_date: string;
  billing_day: number;
  end_date: string | null;
  commitment_months: number;
  prices_include_vat: boolean;
  status: string;
  // server kept: one cycle before VAT, and the next cycle date
  amount_agorot: number;
  next_cycle_on: string | null;
  // owner (353) ג: a resume that makes up the missed cycles makes them up to this day (server only)
  make_up_until: string | null;
  paused_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  currency: string;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type RecurringBillingLineRow = {
  id: string;
  organization_id: string;
  billing_id: string;
  position: number;
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price_agorot: number;
  discount_bp: number | null;
  discount_agorot: number | null;
  total_agorot: number;
  vat_exempt: boolean;
  price_source: string;
  price_list_id: string | null;
  price_list_name: string | null;
  // server-only: the special price a copied deal line named (review of (914))
  customer_price_id: string | null;
  currency: string;
  created_at: string;
  updated_at: string;
};

export type RecurringBillingCycleRow = {
  id: string;
  organization_id: string;
  billing_id: string;
  cycle_on: string;
  period_end: string;
  net_agorot: number;
  vat_agorot: number;
  total_agorot: number;
  vat_rate_bp: number | null;
  currency: string;
  status: string;
  accounting_document_id: string | null;
  task_id: string | null;
  // owner (352) ב: the draft order the job made for the cycle (server only)
  order_id: string | null;
  documented_at: string | null;
  // SUB-06 (fourth review 4): the cycle's exempt net, frozen when it is made (server only; null before)
  exempt_agorot: number | null;
  created_at: string;
  updated_at: string;
};

export type RecurringBillingEventRow = {
  id: string;
  organization_id: string;
  billing_id: string;
  kind: string;
  old_amount_agorot: number | null;
  new_amount_agorot: number | null;
  effective_on: string | null;
  currency: string;
  // cycles_skipped: the billing dates a gap passed over
  skipped_cycles: number | null;
  // a cancel's reason and whether it fell inside the commitment (owner (355) א); a resume's choice (owner (353) ג)
  reason: string | null;
  in_commitment: boolean | null;
  make_up: boolean | null;
  actor_id: string | null;
  created_at: string;
};

// SUB-06/07 (migration recurring_auto_charge): one per billing, server-written: the automatic charge's switch, the saved card
// for display only (never the card number) and the provider's hosted page last made for the customer
export type RecurringChargeMethodRow = {
  id: string;
  organization_id: string;
  billing_id: string;
  provider: string;
  enabled: boolean;
  card_last4: string | null;
  card_exp_month: number | null;
  card_exp_year: number | null;
  card_saved_at: string | null;
  // pending | ready | failed | saved
  page_status: string | null;
  page_at: string | null;
  enabled_at: string | null;
  enabled_by: string | null;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
};

// SUB-06/08 (migration recurring_auto_charge): one row per charge attempt of a cycle, server-written
export type RecurringChargeRow = {
  id: string;
  organization_id: string;
  billing_id: string;
  cycle_id: string;
  // 1 = the cycle's charge; 2..4 = the retries on days 1, 3 and 7 after the first failure
  attempt: number;
  // pending | paid | failed | unrecorded | cancelled
  status: string;
  amount_agorot: number;
  currency: string;
  provider: string;
  run_on: string;
  job_id: string | null;
  provider_payment_id: string | null;
  error_code: string | null;
  // charged | declined | amount_mismatch
  provider_reported: string | null;
  payment_id: string | null;
  task_id: string | null;
  failure_handled_at: string | null;
  closed_by: string | null;
  closed_at: string | null;
  // charged | not_charged
  close_outcome: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PaymentPromiseRow = {
  id: string;
  organization_id: string;
  // exactly one: a document, or the whole customer (a contact without a company, or a company)
  document_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  promised_date: string;
  note: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// COL-03: the documents a customer promise covered (open when it was made; server-made, never changed).
export type PaymentPromiseDocumentRow = {
  id: string;
  organization_id: string;
  promise_id: string;
  document_id: string;
  created_at: string;
};

export type PaymentRow = {
  id: string;
  organization_id: string;
  deal_id: string | null;
  contact_id: string | null;
  // ORD-06 part two: the numbered order it belongs to (set on insert only)
  order_id: string | null;
  amount_agorot: number;
  currency: string;
  paid_on: string;
  method: string;
  installments: number | null;
  reference: string | null;
  note: string | null;
  status: string;
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  // PAY-03: the optional "מקדמה" mark, with at most one link to a quote or an order of the same customer
  is_advance: boolean;
  advance_quote_id: string | null;
  advance_order_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // PAY-04: a cheque's details (migration cheques)
  cheque_number: string | null;
  cheque_bank: string | null;
  cheque_bank_name: string | null;
  cheque_branch: string | null;
  // DOC-06, owner (502): the cheque's account number (optional; Morning needs it)
  cheque_account: string | null;
  cheque_due_date: string | null;
  cheque_status: string | null;
  cheque_unbounce_reason: string | null;
};

// PAY-03: the server's credit totals per company and per contact (owners and admins read them)
export type CustomerCreditTotalRow = {
  id: string;
  organization_id: string;
  company_id: string | null;
  contact_id: string | null;
  credit_agorot: number;
  currency: string;
  updated_at: string;
};

// BAL-02: each open document's balance per customer it belongs to (written by triggers only; owners and admins read)
export type DebtDocumentCustomerRow = {
  id: string;
  organization_id: string;
  document_id: string;
  company_id: string | null;
  contact_id: string | null;
  balance_agorot: number;
  due_date: string | null;
  currency: string;
  updated_at: string;
};

// BAL-02: a customer's open debt, and its open amounts grouped by due date (written by triggers only; owners and admins read)
export type CustomerDebtTotalRow = {
  id: string;
  organization_id: string;
  company_id: string | null;
  contact_id: string | null;
  open_agorot: number;
  due_dates: string[];
  due_amounts: number[];
  currency: string;
  updated_at: string;
};

// PAY-03: the server's list of payments with credit per company they belong to (written by triggers only; members read the
// rows of payments they read)
export type PaymentCreditCompanyRow = {
  id: string;
  organization_id: string;
  payment_id: string;
  company_id: string;
  credit_agorot: number;
  currency: string;
  updated_at: string;
};

// DOC-01: an accounting document issued outside the system, recorded on a deal or a contact (migration
// accounting_documents). Never deleted; cancelled with a reason.
export type AccountingDocumentRow = {
  id: string;
  // BRN-01: the branch (display only; removing the branch clears it)
  branch_id: string | null;
  // DOC-14 (owner (409) ב): a credit invoice's reason, written by the provider layer (server only)
  credit_reason: string | null;
  organization_id: string;
  deal_id: string | null;
  contact_id: string | null;
  // ORD-06 part two: the numbered order it belongs to (set on insert only)
  order_id: string | null;
  // PAY-02: on a tax invoice, the proforma it bills (set once)
  proforma_id: string | null;
  // GAP-12: a company's opening balance (only that type; set on insert only)
  company_id: string | null;
  // GAP-12: the import that recorded this opening balance (server only)
  import_job_id: string | null;
  // PAY-02 answer 7: on a tax invoice or a proforma, when it should be paid (filled from the customer's terms)
  due_date: string | null;
  doc_type: string;
  // GAP-12: null on an opening balance (no running number), set on every other type
  number: string | null;
  doc_date: string;
  // GAP-12: signed on an opening balance (negative = a credit), 0 and up on every other type
  amount_agorot: number;
  currency: string;
  status: string;
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // DOC-02: the issuing provider and its id there (server only; null = recorded by hand)
  provider: string | null;
  provider_document_id: string | null;
  // DOC-02: the Tax Authority's allocation number (tax invoices only)
  allocation_number: string | null;
  // DOC-10: the provider did not get an allocation number (server only; both or neither; a closed list of codes)
  allocation_failed_at: string | null;
  allocation_error_code: string | null;
  // DOC-02: the VAT split as printed (both or neither; net + vat = amount)
  net_agorot: number | null;
  vat_agorot: number | null;
  vat_rate_bp: number | null;
  // DOC-02: the source quote (accepted, same customer) and a credit invoice's original document
  quote_id: string | null;
  original_document_id: string | null;
  // DOC-12, owner (472) ג: imported with the provider's history (server only); out of debt until an owner or admin clears it
  imported_at: string | null;
  // DOC-06, owner (480) ג: our total when the provider's differs, and the rounding review mark (server only)
  expected_total_agorot: number | null;
  rounding_review_at: string | null;
};

// DOC-02: a line of an accounting document (migration document_details), written with its document only, never changed
export type AccountingDocumentLineRow = {
  id: string;
  organization_id: string;
  document_id: string;
  position: number;
  product_id: string | null;
  // DOC-14 (owner (411) ב): on a credit invoice's line, the original's line it credits (server only)
  credited_line_id: string | null;
  description: string;
  quantity: number;
  unit_price_agorot: number;
  discount_agorot: number;
  vat_exempt: boolean;
  total_agorot: number;
  currency: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// PAY-02: a share of a payment allocated to a tax invoice or a proforma (migration payment_allocations). Never deleted:
// undone by an owner or admin (removed_at), released by the server (released_at).
export type PaymentAllocationRow = {
  id: string;
  organization_id: string;
  payment_id: string;
  document_id: string;
  amount_agorot: number;
  currency: string;
  released_at: string | null;
  removed_at: string | null;
  removed_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// PAY-08: a refund of a payment (migration payment_refunds). Never deleted: cancelled with a reason, then frozen.
export type PaymentRefundRow = {
  id: string;
  organization_id: string;
  payment_id: string;
  amount_agorot: number;
  currency: string;
  refunded_on: string;
  method: string;
  reference: string | null;
  note: string | null;
  credit_document_id: string | null;
  status: string;
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  payment_status_before: string | null;
  // owner (850) ב: server only; true when a payment link's refund request recorded it (migration payment_webhook_retention)
  provider_made: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// LNK-02: a payment link for an amount, from a quote, an order, an open document or a contact (migration payment_links).
// Never deleted: a pending link is cancelled. The page is the provider's; card details never reach us (LNK-03).
export type PaymentLinkRow = {
  id: string;
  organization_id: string;
  quote_id: string | null;
  order_id: string | null;
  accounting_document_id: string | null;
  contact_id: string | null;
  amount_agorot: number;
  currency: string;
  max_installments: number;
  expires_on: string;
  expires_at: string;
  title: string | null;
  provider: string;
  provider_link_id: string | null;
  hosted_url: string | null;
  status: string;
  status_at: string | null;
  // when the closing job last judged its source (server only)
  source_checked_at: string | null;
  // the server cancelled it because its source closed ('source_closed') or its page was not made ('page_failed'); null for a person's cancel
  closed_reason: string | null;
  // LNK-02: when the worker kept the provider's page, and the provider's last error code (server only)
  page_created_at: string | null;
  page_error_code: string | null;
  // LNK-04: the provider's id of the payment that paid it (server only)
  provider_payment_id: string | null;
  // RVW-121: a paid free link detached from its purged contact (server only)
  former_contact_id: string | null;
  customer_deleted_at: string | null;
  // LNK-05: the customer first opened the provider's page, when the link was abandoned, and the first failed attempt (server only)
  opened_at: string | null;
  abandoned_at: string | null;
  failed_at: string | null;
  payment_id: string | null;
  paid_at: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// GAP-12: a share of a negative opening balance (a customer's credit) offset against a document of the same customer
// (migration opening_credit). Never deleted: undone by an owner or admin (removed_at), released by the server (released_at).
export type OpeningCreditAllocationRow = {
  id: string;
  organization_id: string;
  credit_document_id: string;
  document_id: string;
  amount_agorot: number;
  currency: string;
  released_at: string | null;
  removed_at: string | null;
  removed_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// ORD-04: a step of an order's payment schedule (migration order_payment_steps); the shape of a quote's
export type OrderPaymentStepRow = {
  id: string;
  organization_id: string;
  order_id: string;
  position: number;
  name: string;
  percent_bp: number;
  due_date: string | null;
  milestone: string | null;
  created_at: string;
  updated_at: string;
};

// ORD-07: a delivery of a numbered order (migration order_deliveries); seq, number_display, shipped_at, delivered_at and
// created_by are the server's
export type OrderDeliveryRow = {
  id: string;
  organization_id: string;
  order_id: string;
  seq: number;
  number_display: string | null;
  status: string;
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
// ORD-07: what a delivery holds, one row per order item line
export type OrderDeliveryLineRow = {
  id: string;
  organization_id: string;
  delivery_id: string;
  order_line_id: string;
  quantity: number;
  created_at: string;
  updated_at: string;
};

// QUO-09: the customer's decision on a quote (migration quote_decisions); written only by public.quote_public_decide, read
// only by owners and admins. ip and user_agent are kept in full (owner, 18 October 2026); a privacy erasure empties them.
export type QuoteDecisionRow = {
  id: string;
  organization_id: string;
  quote_id: string;
  decision: string;
  decided_at: string;
  signer_name: string | null;
  signer_id_number: string | null;
  signature_kind: string | null;
  signature_image: string | null;
  wording_version: string | null;
  content_sha256: string;
  ip: string | null;
  user_agent: string | null;
  decline_reason: string | null;
  erased_at: string | null;
  created_at: string;
  // QUO-08 (migration quote_page_options_question): the optional lines the customer ticked, the SHA-256 of the version's
  // fingerprint with that choice, the totals as sent and as accepted (an acceptance made since; null otherwise)
  optional_line_ids: string[] | null;
  choice_sha256: string | null;
  sent_net_total_agorot: number | null;
  sent_total_agorot: number | null;
  accepted_subtotal_agorot: number | null;
  accepted_discount_total_agorot: number | null;
  accepted_net_total_agorot: number | null;
  accepted_vat_agorot: number | null;
  accepted_total_agorot: number | null;
  currency: string;
  // SGN-07 (migration in_person_signing): accepted face to face on the rep's device, and that rep (both or neither)
  in_person: boolean | null;
  in_person_by: string | null;
  // QUO-21: the alternative the customer accepted (server only; null = none)
  alternative: number | null;
};

// ORD-05: the customer's answer on an order through its link (migration order_links); the shape of QuoteDecisionRow.
// Written only by public.order_public_decide, read only by owners and admins.
export type OrderDecisionRow = {
  id: string;
  organization_id: string;
  order_id: string;
  decision: string;
  decided_at: string;
  signer_name: string | null;
  signer_id_number: string | null;
  signature_kind: string | null;
  signature_image: string | null;
  wording_version: string | null;
  content_sha256: string;
  ip: string | null;
  user_agent: string | null;
  decline_reason: string | null;
  erased_at: string | null;
  created_at: string;
};

// SGN-02: a document filled from a template and sent from one record for signature (migration signature_documents). No client
// writes; read by the record's readers. status: sent | viewed | signed | cancelled.
export type SignatureDocumentRow = {
  id: string;
  organization_id: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  template_id: string | null;
  title: string;
  body: string;
  status: string;
  sent_by: string | null;
  sent_at: string;
  viewed_at: string | null;
  signed_at: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  expires_at: string | null;
  content_sha256: string;
  // server only (review 1): the leads and contacts it was about when sent and signed, for erasure
  people: string[];
  // owner (219) ב: the record it was on, once purged (server only)
  former_lead_id: string | null;
  former_contact_id: string | null;
  former_company_id: string | null;
  former_deal_id: string | null;
  customer_deleted_at: string | null;
  erased_at: string | null;
  // (234) ב: when a person's erasure first changed its text (server only)
  text_erased_at: string | null;
  // SGN-03 (migration signature_status_reminders): when the expiry job stamped an unsigned document past expires_at (server only)
  expired_at: string | null;
  // SGN-04 (migration contract_renewals): a signed document's last day and renewal day (dates; set by the server and
  // public.signature_document_set_validity only)
  valid_until: string | null;
  renewal_on: string | null;
  // (283) ב (migration signature_answers): when the renewal job found the last day had passed and closed its renewal tasks
  // (server only; cleared when the last day changes)
  contract_expired_at: string | null;
  // SGN-05 (migration signature_signer_fields): the template's signer fields as they were when the document was made (server only)
  signer_fields: Json;
  created_at: string;
  updated_at: string;
};

// SGN-02: the customer's signature of a document (as quote_decisions). Written only by public.signature_public_sign, read only
// by owners and admins.
export type SignatureSignatureRow = {
  id: string;
  organization_id: string;
  document_id: string;
  signed_at: string;
  signer_name: string | null;
  signer_id_number: string | null;
  signature_kind: string;
  signature_image: string | null;
  wording_version: string;
  content_sha256: string;
  ip: string | null;
  user_agent: string | null;
  erased_at: string | null;
  created_at: string;
  // SGN-07 (migration in_person_signing): signed face to face on the rep's device, and that rep (both or neither)
  in_person: boolean | null;
  in_person_by: string | null;
  // SGN-05 (migration signature_signer_fields): what the signer filled in, the outcome per field of the write back to the
  // record (written | same | kept | skipped | none), the SHA-256 of the document with the values, and when an erasure emptied them
  field_values: Json;
  field_outcomes: Json;
  fields_sha256: string | null;
  fields_erased_at: string | null;
};

// CNS-06: the business's do-not-market list (migration consent_blocklist). Owners and admins read it; written only by
// consent_blocklist_add / consent_blocklist_remove. The address is never stored; its hash is not selectable.
export type ConsentBlocklistRow = {
  id: string;
  organization_id: string;
  // "phone" | "email"
  kind: string;
  // BlocklistChannel (src/features/consent-blocklist/model.ts): all | email | sms | whatsapp | phone
  channel: string;
  // HMAC of the address with consent_hash_key (null while the key is missing); clients may not select it
  address_hash: string | null;
  hash_version: number;
  // BlocklistReason
  reason: string;
  added_by: string | null;
  removed_at: string | null;
  removed_by: string | null;
  // BlocklistRemovedReason
  removed_reason: string | null;
  // CNS-06 answer 4: the owner's or admin's note (up to 200 characters), emptied by a privacy erasure of the person;
  // clients may not select it (read through consent_blocklist_find)
  note: string | null;
  created_at: string;
  updated_at: string;
};

// QUO-10: a customer's views of a quote (migration quote_views). Written by public.quote_public only; read by whoever
// reads the quote.
// FLD-12 (owner (542) ב): per business and record type, the generation of the stored computed values (server only)
export type ComputedFieldStateRow = {
  id: string;
  organization_id: string;
  object_type: string;
  generation: number;
  rows_generation: number;
  refreshed_generation: number;
  refreshed_on: string | null;
  has_formulas: boolean;
  has_rollups: boolean;
  uses_today: boolean;
  job_id: string | null;
  rows_cursor: string | null;
  rows_pass: number;
  created_at: string;
  updated_at: string;
};

// FLD-12 (owner (542) ב, (543) ב): a record's stored formula values (every reader of the record) or business-wide roll-ups
// (only a viewer who sees every record); server only. Read through the computed fields stored_formulas / stored_rollups.
export type StoredComputedRow = {
  id: string;
  organization_id: string;
  object_type: string;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  record_id: string | null;
  fields: Json;
  generation: number;
  stale_since: string | null;
  refreshed_at: string | null;
  created_at: string;
};
export type StoredFormulaValueRow = StoredComputedRow & { computed_on: string | null };

export type QuoteViewRow = {
  id: string;
  organization_id: string;
  quote_id: string;
  first_viewed_at: string;
  last_viewed_at: string;
  view_count: number;
  created_at: string;
};

// PKG-01: a customer's punch card (migration punch_cards). Written only by the punch_card_* functions; never deleted by a
// person (cancelled with a reason). Status pending | active | cancelled; expires_on is the last day it may be used.
export type PunchCardRow = {
  id: string;
  organization_id: string;
  contact_id: string;
  product_id: string;
  name: string;
  entries_total: number;
  validity_count: number | null;
  validity_unit: string | null;
  status: string;
  payment_id: string | null;
  activated_at: string | null;
  activated_by: string | null;
  activated_manually: boolean;
  expires_on: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  transferred_at: string | null;
  transferred_by: string | null;
  // server only: what it was sold for, the order/quote line and unit an automatic opening came from (owner (85) ב), when
  // its payment stopped counting (review finding 1), every earlier holder (owner (87) ב)
  price_agorot: number;
  currency: string;
  order_line_id: string | null;
  quote_line_id: string | null;
  unit_no: number | null;
  payment_void_at: string | null;
  former_contact_ids: string[];
  // [{contact, until}]: every earlier holder and until when (second review, finding 5)
  holder_history: Json;
  // the quick-sale deal line it was opened from
  deal_line_id: string | null;
  // PKG-06: server only: who paid, when the holder is a line's service recipient other than the payer
  payer_contact_id: string | null;
  payer_company_id: string | null;
  // PKG-06 (review LOW 3): server only, true once the card had a payer other than its holder; never cleared
  opened_for_other_payer: boolean;
  // PKG-06 (owner (168) ב, (173) ב): server only, the contact a merge made both the payer and the holder (its own purchase)
  payer_holder_id: string | null;
  // GAP-12: server only, the import that opened it with the previous system's balance
  import_job_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

// PKG-02: an entry of a punch card used by a held meeting (migration punch_card_uses). Written by the server only; given
// back with returned_at (return_kind meeting | manual, a manual one with its reason).
export type PunchCardUseRow = {
  id: string;
  organization_id: string;
  card_id: string;
  meeting_id: string | null;
  used_on: string;
  returned_at: string | null;
  returned_by: string | null;
  return_kind: string | null;
  return_reason: string | null;
  // GAP-12: an entry the previous system had already used, written by an import (no meeting)
  imported: boolean;
  // PKG-04: the cancellation policy used this entry (late_cancel | no_show); null = a held meeting or an import
  policy_kind: string | null;
  // PKG-05: the class enrollment this entry was used for (no meeting_id then)
  enrollment_id: string | null;
  created_at: string;
  updated_at: string;
};

// PKG-04: the business's cancellation policy (migration cancellation_policy). One row per business; members read, owners and
// admins of a writable business write through column grants; no delete.
export type CancellationPolicyRow = {
  id: string;
  organization_id: string;
  enabled: boolean;
  late_hours: number;
  // none | use_entry | fee
  late_cancel_action: string;
  no_show_action: string;
  fee_agorot: number | null;
  // TAX-06: ILS only
  currency: string;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// PKG-05: a lead or contact on a class (migration group_classes). Read by whoever reads the class meeting; written by whoever
// may edit it (status and attendance only); the database decides enrolled or waitlisted; no delete.
export type ClassEnrollmentRow = {
  id: string;
  organization_id: string;
  meeting_id: string;
  lead_id: string | null;
  contact_id: string | null;
  // enrolled | waitlisted | cancelled
  status: string;
  // attended | absent
  attendance: string | null;
  attended_at: string | null;
  punch_card_use_id: string | null;
  enrolled_by: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  created_at: string;
  updated_at: string;
};

// PKG-04: what the cancellation policy did to a meeting (server written; read by whoever reads the meeting).
export type MeetingPolicyEventRow = {
  id: string;
  organization_id: string;
  meeting_id: string;
  // late_cancel | no_show | early_cancel | staff_cancel
  kind: string;
  // use_entry | fee | refund_deposit
  action: string;
  contact_id: string | null;
  lead_id: string | null;
  punch_card_use_id: string | null;
  fee_agorot: number | null;
  // TAX-06: ILS only
  currency: string;
  deposit_kept: boolean;
  task_id: string | null;
  // a paid deposit given back on a late cancel or no-show whose action is not a fee
  deposit_refund_agorot: number | null;
  // the refund task of a use_entry event (a refund_deposit event keeps it in task_id)
  refund_task_id: string | null;
  // no_card | no_person
  note: string | null;
  waived_at: string | null;
  waived_by: string | null;
  waive_reason: string | null;
  ended_at: string | null;
  // PKG-05: the class enrollment an event is about; null = the meeting's own
  enrollment_id: string | null;
  created_at: string;
  updated_at: string;
};

// MSG-03: a message sent to or received from a lead or contact (migration messages). Written by the server only (the
// OPS-04 queue when a message.send job ends); read by whoever reads the record.
export type MessageRow = {
  id: string;
  organization_id: string;
  lead_id: string | null;
  contact_id: string | null;
  // email | sms | whatsapp
  channel: string;
  // outbound | inbound
  direction: string;
  // sent | delivered | read | failed (outbound), received (inbound)
  status: string;
  provider: string | null;
  provider_message_id: string | null;
  provider_error_code: string | null;
  job_id: string | null;
  template_code: string | null;
  occurred_at: string;
  sent_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
};

// WA-03 (owner (747) א, migration whatsapp_inbound): the text of a WhatsApp message, one row per public.messages row of
// channel whatsapp, on the same lead or contact. Written by the server only; read by whoever reads the record.
export type WhatsAppMessageRow = {
  id: string;
  organization_id: string;
  message_id: string;
  lead_id: string | null;
  contact_id: string | null;
  // inbound | outbound
  direction: string;
  // text | image | audio | video | document | sticker | location | contacts | interactive | button | reaction | order | system | unsupported | other
  message_type: string;
  body: string | null;
  occurred_at: string;
  created_at: string;
  updated_at: string;
  // owner (770) ב: the connection an inbound message came in on (null for an outbound one or a deleted connection)
  integration_id: string | null;
  // the number an inbound message came from (E.164); null on outbound rows
  from_e164: string | null;
  // WA-05: an inbound media item: pending | stored | not_stored (null = no media); server only
  media_state: string | null;
  // WA-05: why it was not stored (type | size | quota | gone | provider | connection | record_gone | feature_off | daily_limit | unavailable | expired)
  media_code: string | null;
  // WA-05: the record file it was kept as (emptied when a person removes the file)
  media_file_id: string | null;
  // WA-05: a location's point
  latitude: number | null;
  longitude: number | null;
};

// EML-04 / CAP-14 (migration inbound_email): the subject and plain text of an inbound email, one row per public.messages row of
// channel email, on the same lead or contact. Written by the server only; read by whoever reads the record.
// ECM-03: the text a visitor wrote in the site widget's chat box, kept with its public.messages row (channel 'site');
// read by whoever reads the record; server writes only
export type SiteChatMessageRow = {
  id: string;
  organization_id: string;
  message_id: string;
  lead_id: string | null;
  contact_id: string | null;
  // plain text, never drawn as HTML
  body: string;
  created_at: string;
};

export type EmailMessageRow = {
  id: string;
  organization_id: string;
  message_id: string;
  lead_id: string | null;
  contact_id: string | null;
  // inbound | outbound
  direction: string;
  subject: string | null;
  // plain text (HTML stripped), never drawn as HTML
  body: string | null;
  // how many attachments the email carried
  attachment_count: number;
  // owner (784) א: the attachments kept as record files, in order (server only; a removed file's id may stay)
  attachment_file_ids: string[];
  // owner (784) א: the ones not kept, by code (server only)
  attachments_not_stored: Json;
  // owner (814) ב: the people a stored reply was forwarded to (server only)
  forwarded_to: string[];
  // owner (817) ב: not forwarded because the business switched forwards off (server only)
  forward_off: boolean;
  // the provider proved the From address (DMARC-aligned); server only
  sender_verified: boolean;
  occurred_at: string;
  created_at: string;
  updated_at: string;
};

// WA-04: the business's WhatsApp Cloud templates (migration whatsapp_outbound). status, rejection_code, meta_template_id,
// submitted_at, decided_at and variables are the server's; meta_template_id has no client select grant.
export type WhatsAppCloudTemplateRow = {
  id: string;
  organization_id: string;
  name: string;
  // he | en
  language: string;
  // marketing | utility | authentication
  category: string;
  body: string;
  variables: number;
  // draft | pending | approved | rejected | paused
  status: string;
  rejection_code: string | null;
  meta_template_id: string | null;
  submitted_at: string | null;
  decided_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  // PKG-03 (773) ג: null | low | expiry, the business's punch card notice of that kind (owners/admins)
  punch_card_kind: string | null;
  // (821) א: null | meeting_confirm | meeting_moved | meeting_day | meeting_hour | collection_reminder (owners/admins)
  automatic_kind: string | null;
  // (884) ב: one URL button ending in the customer's CAL-10b change or cancel link, and its text (content; utility only)
  meeting_link_button: boolean;
  button_text: string | null;
};

// MSG-07: the inbox state of a lead's or contact's conversation (migration conversation_inbox). Made and kept by the
// server from public.messages; a person changes only assigned_to and status (open | waiting | closed).
export type ConversationStateRow = {
  id: string;
  organization_id: string;
  lead_id: string | null;
  contact_id: string | null;
  assigned_to: string | null;
  // open | waiting | closed
  status: string;
  status_changed_at: string | null;
  last_message_at: string;
  // inbound | outbound
  last_direction: string;
  last_inbound_at: string | null;
  // email | sms | whatsapp
  channels: string[];
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

// QUO-02: a line of a quote (migration quotes). kind item | group; unit_name, total_agorot and a product line's
// vat_exempt and billing are set by trigger quote_lines_check.
export type QuoteLineRow = {
  id: string;
  organization_id: string;
  quote_id: string;
  position: number;
  kind: string;
  product_id: string | null;
  name: string;
  description: string | null;
  unit_name: string | null;
  quantity: number;
  unit_price_agorot: number;
  discount_bp: number | null;
  discount_agorot: number | null;
  vat_exempt: boolean;
  billing: string;
  is_optional: boolean;
  optional_selected: boolean;
  price_source: string;
  price_list_id: string | null;
  price_list_name: string | null;
  // PL-04 (owner (914) א): the special price a 'customer_price' line was priced by (null after a copy or its removal)
  customer_price_id: string | null;
  total_agorot: number;
  currency: string;
  // PRD-09: single | itemised on a bundle line (null on any other line); the bundle's parts when the line was added
  bundle_display: string | null;
  bundle_items: Json | null;
  // PKG-06: the service recipient of a punch card line (null = the payer)
  recipient_contact_id: string | null;
  // PKG-06 (owner (156) א): the recipient's name as sent (server only), and whose name it is (erasure finds it)
  recipient_name: string | null;
  recipient_named_contact_id: string | null;
  // QUO-21: the alternative the line belongs to (1..3; null = counted in every alternative)
  alternative: number | null;
  created_at: string;
  updated_at: string;
};

type QuoteWrite = {
  title?: string;
  contact_id?: string | null;
  company_id?: string | null;
  valid_until?: string | null;
  prices_include_vat?: boolean;
  no_vat_reason?: string | null;
  no_vat_note?: string | null;
  discount_bp?: number | null;
  discount_agorot?: number | null;
  notes?: string | null;
  terms?: string | null;
  currency?: string;
  alternative_names?: string[] | null;
};

type QuoteLineWrite = {
  position?: number;
  name?: string;
  description?: string | null;
  quantity?: number;
  unit_price_agorot?: number;
  discount_bp?: number | null;
  discount_agorot?: number | null;
  vat_exempt?: boolean;
  billing?: string;
  is_optional?: boolean;
  optional_selected?: boolean;
  price_source?: string;
  price_list_id?: string | null;
  customer_price_id?: string | null;
  currency?: string;
  bundle_display?: string | null;
  recipient_contact_id?: string | null;
  alternative?: number | null;
};

// DLI-01: a product line on a deal (migration deal_lines). total_agorot, price_includes_vat (one mode per deal),
// vat_exempt (a product line's; a free line's is the person's) and price_list_name are set by trigger deal_lines_check; price_source is product | price_list | manual.
export type DealLineRow = {
  id: string;
  organization_id: string;
  deal_id: string;
  position: number;
  product_id: string | null;
  description: string;
  quantity: number;
  unit_price_agorot: number;
  discount_bp: number | null;
  discount_agorot: number | null;
  total_agorot: number;
  price_includes_vat: boolean;
  vat_exempt: boolean;
  price_source: string;
  price_list_id: string | null;
  price_list_name: string | null;
  // PL-04 (owner (914) א): the special price a 'customer_price' line was priced by (null after a copy or its removal)
  customer_price_id: string | null;
  currency: string;
  // DLI-04: one_time | monthly | quarterly | yearly (trigger deal_lines_billing: a product line's is its
  // product's; a free line's the person's); null = saved before DLI-04, counts in the deal's own period
  billing: string | null;
  // PRD-09: single | itemised on a bundle line (null on any other line)
  bundle_display: string | null;
  created_at: string;
  updated_at: string;
};

// PRD-09: a part of a bundle (migration product_bundles): another product (never a bundle) and its quantity per one bundle.
export type ProductBundleItemRow = {
  id: string;
  organization_id: string;
  bundle_id: string;
  component_id: string;
  quantity: number;
  position: number;
  created_at: string;
  updated_at: string;
};

// PRD-09: a bundle's part as a quote or order line keeps it in bundle_items (app.bundle_snapshot), per one bundle
export type BundleItemSnapshot = { name: string; quantity: number; unit_name: string | null };

// PRD-01: the product catalog (migration products). kind, vat_kind and billing are text with check
// constraints (PRODUCT_KINDS, VAT_KINDS, BILLINGS in src/features/products/schema.ts). archived_at is stamped by trigger.
export type ProductRow = {
  id: string;
  organization_id: string;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id: string | null;
  name: string;
  description: string | null;
  sku: string | null;
  category_id: string | null;
  kind: string;
  unit_id: string | null;
  price_agorot: number;
  price_includes_vat: boolean;
  currency: string;
  vat_kind: string;
  billing: string;
  duration_minutes: number | null;
  barcode: string | null;
  is_active: boolean;
  archived_at: string | null;
  // PRD-05: the import that created the product (set on insert only)
  import_job_id: string | null;
  // PKG-01: a punch card's settings (kind 'punch_card' only; empty on every other kind)
  punch_entries: number | null;
  punch_validity_count: number | null;
  punch_validity_unit: string | null;
  punch_meeting_type_ids: string[] | null;
  // PRD-01 follow-up (migration product_custom_fields): the product's custom fields (field_definitions.object_type 'product')
  custom_fields: Json;
  created_at: string;
  updated_at: string;
};

// PRD-06: the cost of a product, per unit (migration product_costs); readable only under app.can_view_costs
export type ProductCostRow = {
  id: string;
  organization_id: string;
  product_id: string;
  cost_agorot: number;
  currency: string;
  created_at: string;
  updated_at: string;
};

// PRD-06 follow-up: the cost of a deal line, a copy of its product's cost taken when the line was made; readable only
// under app.can_view_costs, editable while the deal is open
export type DealLineCostRow = {
  id: string;
  organization_id: string;
  deal_line_id: string;
  cost_agorot: number;
  currency: string;
  created_at: string;
  updated_at: string;
};

type ProductWrite = {
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id?: string | null;
  name: string;
  description?: string | null;
  sku?: string | null;
  category_id?: string | null;
  kind?: string;
  unit_id?: string | null;
  price_agorot?: number;
  price_includes_vat?: boolean;
  currency?: string;
  vat_kind?: string;
  billing?: string;
  duration_minutes?: number | null;
  barcode?: string | null;
  is_active?: boolean;
  // PKG-01
  punch_entries?: number | null;
  punch_validity_count?: number | null;
  punch_validity_unit?: string | null;
  punch_meeting_type_ids?: string[] | null;
  // PRD-01 follow-up: insert and update (a "$merge" object on update, migration product_custom_fields)
  custom_fields?: Json;
};

// GOL-01: a target per person, team or organization, period and metric (migration goals).
// scope, period and metric are text with check constraints (GoalScope, GoalPeriod, GoalMetric in src/features/goals/metrics.ts).
export type GoalRow = {
  id: string;
  organization_id: string;
  scope: string;
  user_id: string | null;
  team_id: string | null;
  period: string;
  period_start: string;
  metric: string;
  target: number;
  created_at: string;
  updated_at: string;
};

export type DealRow = {
  id: string;
  organization_id: string;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id: string | null;
  // BRN-01: the branch (display only; removing the branch clears it)
  branch_id: string | null;
  name: string;
  amount_agorot: number;
  currency: string;
  pipeline_id: string;
  stage_id: string;
  // maintained by the sync_deal_stage trigger
  status: StageKind;
  probability: number;
  expected_close_date: string | null;
  // set by trigger on insert and on a change of stage; a person cannot write it (deals_sync_stage_entered)
  stage_entered_at: string;
  // postponed: not stuck before this day (org time zone); whoever may edit the deal writes it
  snoozed_until: string | null;
  closed_at: string | null;
  // the picked reason's name (a snapshot, set by trigger), or old free text
  lost_reason: string | null;
  // DEAL-03: the reason picked from the organization's list, and the competitor
  lost_reason_id: string | null;
  competitor: string | null;
  contact_id: string | null;
  company_id: string | null;
  source_id: string | null;
  owner_id: string | null;
  team_id: string | null;
  tag_ids: string[];
  custom_fields: Json;
  // DEAL-11: the deal this follow-up continues; set once by a person (deals_previous_check)
  previous_deal_id: string | null;
  // DEAL-07: null = one-time, 'monthly' | 'yearly'; a recurring deal has an amount (deal's currency) and a start date
  billing_kind: string | null;
  recurring_amount_agorot: number | null;
  recurring_start_date: string | null;
  renewal_date: string | null;
  // DEAL-07: true while the value is computed; set by trigger only (deals_amount_auto)
  amount_auto: boolean | null;
  // DLI-03: what a computed value follows, 'lines' | 'first_year' (null on a row computed before DLI-03: first year)
  amount_source: string | null;
  // DLI-03: true while the recurring amount follows the product lines; set by trigger only
  recurring_amount_auto: boolean | null;
  // QUO-13: the accepted quote whose total the amount is; kept by trigger deals_amount_quote only while true
  amount_quote_id: string | null;
  // IMP-03: the import that created the deal; set on insert only (deals_import_tag)
  import_job_id: string | null;
  // GAP-12: the creation date in the system the record was imported from
  original_created_on: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // PKG-01 (owner (107) ב): server only, stamped on the deal public.quick_sale created
  quick_sale_at: string | null;
  deleted_at: string | null;
  // GOL-05: the rep's forecast category (commit | likely | possible), null = none
  forecast_category: string | null;
  // DEAL-12: the amount in a foreign currency (USD | EUR | GBP, whole cents); amount_agorot stays the shekel value
  foreign_currency: string | null;
  foreign_amount: number | null;
  // DEAL-12: server only, the rate (shekels per unit) and its day the shekel value was worked out at
  fx_rate: number | null;
  fx_rate_on: string | null;
};

export type DealInsert = {
  // DEAL-12
  foreign_currency?: string | null;
  foreign_amount?: number | null;
  // GOL-05
  forecast_category?: "commit" | "likely" | "possible" | null;
  // API-02: an outside system's id, unique per business (upsert matches by it)
  external_id?: string | null;
  // BRN-01
  branch_id?: string | null;
  organization_id: string;
  name: string;
  pipeline_id: string;
  stage_id: string;
  // null = empty: the database fills it from the product lines or a recurring deal's first year, else 0 (deals_amount_auto)
  amount_agorot?: number | null;
  // GAP-12: written by an import only
  original_created_on?: string | null;
  currency?: string;
  expected_close_date?: string | null;
  // DEAL-04: the close window's date; cleared on an open deal, never more than a day ahead (deals_sync_stage_close)
  closed_at?: string | null;
  lost_reason?: string | null;
  lost_reason_id?: string | null;
  competitor?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  source_id?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  tag_ids?: string[];
  custom_fields?: Json;
  snoozed_until?: string | null;
  previous_deal_id?: string | null;
  billing_kind?: string | null;
  // null on a recurring deal = follows the product lines (0 while there are none; DLI-03)
  recurring_amount_agorot?: number | null;
  recurring_start_date?: string | null;
  renewal_date?: string | null;
  deleted_at?: string | null;
};

export type ActivityRow = {
  id: string;
  organization_id: string;
  // note | call | meeting | email | whatsapp | sms | stage_change | status_change
  // | conversion | assignment | system
  type: string;
  body: string | null;
  metadata: Json;
  occurred_at: string;
  is_pinned: boolean;
  // GAP-05: a private note, seen only by its author and the organization's owners/admins
  is_private: boolean;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  // TASK-08: the business's name for the kind (activity_types; its base_type equals type)
  activity_type_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ActivityInsert = {
  organization_id: string;
  type: string;
  body?: string | null;
  metadata?: Json;
  occurred_at?: string;
  is_pinned?: boolean;
  // only on a note or an AI summary (check activities_private_types)
  is_private?: boolean;
  lead_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
  activity_type_id?: string | null;
};

// Column grant: only these columns may be updated by a client.
export type ActivityUpdate = {
  body?: string | null;
  metadata?: Json;
  occurred_at?: string;
  is_pinned?: boolean;
  is_private?: boolean;
};

export type TaskRow = {
  id: string;
  organization_id: string;
  title: string;
  description: string | null;
  task_type: string;
  due_at: string | null;
  remind_at: string | null;
  // set when the reminder was sent; cleared when remind_at changes
  reminded_at: string | null;
  priority: number;
  status: TaskStatus;
  completed_at: string | null;
  outcome: string | null;
  owner_id: string | null;
  team_id: string | null;
  lead_id: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  // TASK-04: how the task repeats (shape in src/features/tasks/recurrence.ts); null = once
  recurrence: Json | null;
  // the completed task this one was created from; written by the database only
  recurrence_source_id: string | null;
  // IMP-03: the import that created the task; set on insert only (tasks_import_tag, insert grant only)
  import_job_id: string | null;
  // TASK-08: a type of the business's list; sets task_type from its base (trigger tasks_activity_type_check)
  activity_type_id: string | null;
  // TASK-06 part B: the parent task of a sub-task (one level); set on insert or from the edit form, links copied from it
  parent_task_id: string | null;
  // TASK-06 part B: true on a sub-task the bin took with its parent (server only)
  binned_with_parent: boolean | null;
  // COL-04: the document of a collection reminder task; server only (no client grant), FK set null of the column
  collection_document_id: string | null;
  // DOC-18: the document type a prepare_document automation step asks to issue; server only (no client grant)
  document_prepare_type: string | null;
  // PRJ-01: the project the task belongs to (a person links only a project they read; trigger tasks_project_check)
  project_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

// TKT-01: support tickets (migration tickets); number, opened_via and the stamps are the server's
export type TicketCategoryRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type TicketRow = {
  id: string;
  organization_id: string;
  number: number;
  subject: string;
  description: string | null;
  contact_id: string | null;
  company_id: string | null;
  channel: string;
  opened_via: string;
  category_id: string | null;
  priority: string;
  status: string;
  owner_id: string | null;
  team_id: string | null;
  first_response_at: string | null;
  resolved_at: string | null;
  closed_at: string | null;
  // TKT-03: worked out by the server from the priority's targets (working hours)
  response_due_at: string | null;
  resolve_due_at: string | null;
  response_escalated_at: string | null;
  resolve_escalated_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  // TKT-01 review: server only, set when a purge removed the ticket's contact or company
  former_contact_id: string | null;
  former_company_id: string | null;
  customer_deleted_at: string | null;
  // TKT review 2: server only, the last time a resolved or closed ticket was opened again
  reopened_at: string | null;
  // owner (942) ב: in the recycle bin since (moved in and out by owners, admins and the team's managers)
  deleted_at: string | null;
  // owner (938) ב: server only, the last reply logged (public.ticket_replies)
  last_reply_at: string | null;
  // owner (944) ב: server only, when the current wait for the customer began, and the working minutes each clock stopped
  waiting_since: string | null;
  response_paused_minutes: number;
  resolve_paused_minutes: number;
  // TKT-02: server only, the lead a web form or a shared inbox opened the ticket for (a conversion moves it to the contact)
  lead_id: string | null;
  // TKT-02 review: server only, set when a purge removed the ticket's lead
  former_lead_id: string | null;
};

// TKT-05: a customer's satisfaction score (1..5) on a closed ticket, written once by the answer page
export type TicketSurveyResponseRow = {
  id: string;
  organization_id: string;
  ticket_id: string;
  score: number;
  responded_at: string;
  created_at: string;
};

// TKT-05: the customer's optional comment, apart from the score (emptied by a privacy erasure)
export type TicketSurveyCommentRow = {
  id: string;
  organization_id: string;
  response_id: string;
  comment: string | null;
  erased_at: string | null;
  created_at: string;
};

// owner (938) ב: a reply logged on a ticket (who and when are the server's; never changed or removed by a person)
export type TicketReplyRow = {
  id: string;
  organization_id: string;
  ticket_id: string;
  channel: string;
  body: string | null;
  created_by: string | null;
  created_at: string;
};

// TKT-03: one row per business and priority (working minutes; null = no target)
export type TicketTargetRow = {
  id: string;
  organization_id: string;
  priority: string;
  response_minutes: number | null;
  resolve_minutes: number | null;
  created_at: string;
  updated_at: string;
};

// TKT-04: canned replies and the internal knowledge base
export type TicketCannedReplyRow = {
  id: string;
  organization_id: string;
  name: string;
  body: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type KbCategoryRow = {
  id: string;
  organization_id: string;
  name: string;
  position: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type KbArticleRow = {
  id: string;
  organization_id: string;
  title: string;
  body: string;
  category_id: string | null;
  is_published: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type TaskInsert = {
  organization_id: string;
  title: string;
  description?: string | null;
  task_type?: string;
  due_at?: string | null;
  remind_at?: string | null;
  priority?: number;
  status?: TaskStatus;
  outcome?: string | null;
  owner_id?: string | null;
  team_id?: string | null;
  lead_id?: string | null;
  contact_id?: string | null;
  company_id?: string | null;
  deal_id?: string | null;
  recurrence?: Json | null;
  activity_type_id?: string | null;
  // PRJ-01
  project_id?: string | null;
  parent_task_id?: string | null;
  deleted_at?: string | null;
};

// convert_lead() returns this object as jsonb.
export type ConvertLeadResult = {
  contact_id: string;
  company_id: string | null;
  deal_id: string | null;
};

export type Database = {
  public: {
    Tables: {
      plans: ReadOnlyTable<PlanRow>;
      organizations: Table<
        OrganizationRow,
        // created only through create_organization()
        Record<string, never>,
        {
          name?: string;
          industry?: string | null;
          team_size?: string | null;
          phone?: string | null;
          // MSG-02 (104): checked by organizations_website_check (hint org:website)
          website?: string | null;
          locale?: string;
          timezone?: string;
          currency?: string;
          record_visibility?: RecordVisibility;
          require_mfa?: boolean;
          setup_step?: number | null;
          logo_path?: string | null;
          brand_color?: string | null;
          setup_checklist_hidden_at?: string | null;
        }
      >;
      profiles: Table<
        ProfileRow,
        Record<string, never>,
        {
          full_name?: string | null;
          phone?: string | null;
          avatar_url?: string | null;
          locale?: string;
          timezone?: string | null;
          working_hours?: Json | null;
          signature?: string | null;
          theme?: string | null;
          whats_new_seen_on?: string | null;
          guide_tour_seen_at?: string | null;
        }
      >;
      memberships: Table<
        MembershipRow,
        // created only through create_organization() / accept_invitation()
        Record<string, never>,
        { role?: MembershipRole; seat_type?: SeatType; status?: MembershipStatus; is_available?: boolean }
      >;
      subscriptions: ReadOnlyTable<SubscriptionRow>;
      teams: Table<TeamRow, { organization_id: string; name: string; parent_team_id?: string | null }>;
      team_members: Table<
        TeamMemberRow,
        { organization_id: string; team_id: string; user_id: string; is_manager?: boolean; is_primary?: boolean },
        { is_manager?: boolean; is_primary?: boolean }
      >;
      invitations: Table<
        InvitationRow,
        // created only through create_invitation()
        Record<string, never>,
        { revoked_at?: string | null }
      >;
      pipelines: Table<
        PipelineRow,
        { organization_id: string; name: string; position?: number; is_default?: boolean; deleted_at?: string | null }
      >;
      stages: Table<
        StageRow,
        {
          organization_id: string;
          pipeline_id: string;
          name: string;
          position?: number;
          kind?: StageKind;
          probability?: number;
          color?: string | null;
          rot_days?: number | null;
          required_fields?: string[];
        }
      >;
      lead_statuses: Table<
        LeadStatusRow,
        {
          organization_id: string;
          name: string;
          kind?: LeadStatusKind;
          position?: number;
          color?: string | null;
          is_default?: boolean;
        }
      >;
      lead_sources: Table<
        LeadSourceRow,
        { organization_id: string; name: string; kind?: string; is_active?: boolean }
      >;
      disqualify_reasons: Table<DisqualifyReasonRow, { organization_id: string; name: string; position?: number; is_active?: boolean }>;
      // kind is the server's: no insert or update grant on it
      whatsapp_templates: Table<
        WhatsappTemplateRow,
        { organization_id: string; name: string; body: string; position?: number },
        { name?: string; body?: string; position?: number }
      >;
      // SGN-01: the organization and draft_wording are fixed (column-level grants)
      document_templates: Table<
        DocumentTemplateRow,
        { organization_id: string; name: string; kind?: string; record_type: string; body: string; is_active?: boolean; default_validity_months?: number | null; signer_fields?: Json },
        { name?: string; kind?: string; record_type?: string; body?: string; is_active?: boolean; default_validity_months?: number | null; signer_fields?: Json }
      >;
      // PRM-03: the organization and the base role are fixed (column-level grants)
      custom_roles: Table<
        CustomRoleRow,
        { organization_id: string; name: string; base_role: MembershipRole; scopes?: Json; denied?: string[] },
        { name?: string; scopes?: Json; denied?: string[] }
      >;
      // PRM-04: only the level changes (column-level grants)
      pipeline_access: Table<
        PipelineAccessRow,
        {
          organization_id: string;
          pipeline_id: string;
          subject_kind: string;
          role?: MembershipRole | null;
          custom_role_id?: string | null;
          user_id?: string | null;
          level: string;
        },
        { level?: string }
      >;
      // REC-12: only the level and the last day change (column-level grants)
      record_shares: Table<
        RecordShareRow,
        {
          organization_id: string;
          lead_id?: string | null;
          contact_id?: string | null;
          company_id?: string | null;
          deal_id?: string | null;
          user_id: string;
          level: string;
          ends_on?: string | null;
        },
        { level?: string; ends_on?: string | null }
      >;
      // CHN-03: written only by the accountant_access_* definers; owners/admins and the accountant read
      accountant_access: ReadOnlyTable<AccountantAccessRow>;
      // API-01: made only by api_key_create (no insert grant); only the name changes (column-level grant)
      api_keys: Table<ApiKeyRow, Record<string, never>, { name?: string }>;
      // GAP-07: made only through external_calendar_add; the person renames, switches off and deletes their own
      external_calendars: Table<ExternalCalendarRow, Record<string, never>, { label?: string; is_active?: boolean }>;
      // API-04: written only through webhook_* (no insert or update grant); owners and admins read and delete
      webhooks: ReadOnlyTable<WebhookRow>;
      // API-04: written only by the server; owners and admins read
      webhook_deliveries: ReadOnlyTable<WebhookDeliveryRow>;
      // CMS-01: the organization is fixed (column-level grants); owners and admins only
      commission_plans: Table<
        CommissionPlanRow,
        { organization_id: string; name: string; basis: string; kind: string; rate_bp?: number | null; fixed_agorot?: number | null; tiers?: Json | null; is_active?: boolean },
        { name?: string; basis?: string; kind?: string; rate_bp?: number | null; fixed_agorot?: number | null; tiers?: Json | null; is_active?: boolean }
      >;
      commission_plan_rules: Table<
        CommissionPlanRuleRow,
        { organization_id: string; plan_id: string; product_id?: string | null; category_id?: string | null; rate_bp: number },
        { rate_bp?: number }
      >;
      commission_plan_members: Table<CommissionPlanMemberRow, { organization_id: string; plan_id: string; user_id: string }, { plan_id?: string }>;
      // CMS-03: the deal and the person are fixed; only the share changes
      commission_splits: Table<CommissionSplitRow, { organization_id: string; deal_id: string; user_id: string; share_bp: number }, { share_bp?: number }>;
      // CMS-04: written only by commission_statement_approve
      commission_statements: ReadOnlyTable<CommissionStatementRow>;
      // PRJ-01: managed lists (column-level grants; owners and admins write)
      project_stages: Table<
        ProjectStageRow,
        { organization_id: string; name: string; position?: number; kind?: string; color?: string | null; template_id?: string | null },
        { name?: string; position?: number; kind?: string; color?: string | null }
      >;
      project_templates: Table<
        ProjectTemplateRow,
        { organization_id: string; name: string; description?: string | null; stage_id?: string | null; due_days?: number | null; tasks?: Json; auto_on_won?: boolean; auto_pipeline_id?: string | null; is_active?: boolean },
        { name?: string; description?: string | null; stage_id?: string | null; due_days?: number | null; tasks?: Json; auto_on_won?: boolean; auto_pipeline_id?: string | null; is_active?: boolean }
      >;
      // FSM-01: the organization is fixed and the former_* columns are the server's (column-level grants)
      assets: Table<AssetRow, AssetInsert, Partial<Omit<AssetInsert, "organization_id">>>;
      // FSM-02
      service_call_types: Table<
        ServiceCallTypeRow,
        { organization_id: string; name: string; position?: number; is_active?: boolean },
        { name?: string; position?: number; is_active?: boolean }
      >;
      // FSM-02: the organization and the source are fixed (column-level grants)
      service_calls: Table<ServiceCallRow, ServiceCallInsert, Partial<Omit<ServiceCallInsert, "organization_id" | "source">>>;
      // PRJ-01: the organization and template are fixed (column-level grants)
      // FLD-13: the organization is fixed (column-level grants); a record's type never changes
      custom_object_types: Table<CustomObjectTypeRow, CustomObjectTypeInsert, Partial<Omit<CustomObjectTypeInsert, "organization_id">>>;
      custom_object_records: Table<CustomObjectRecordRow, CustomObjectRecordInsert, Partial<Omit<CustomObjectRecordInsert, "organization_id" | "object_type_id">>>;
      projects: Table<ProjectRow, ProjectInsert, Partial<Omit<ProjectInsert, "organization_id" | "template_id">> & { customer_status_note?: string | null }>;
      // PRJ-02: written only by the server
      project_events: ReadOnlyTable<ProjectEventRow>;
      // PRJ-04: the organization and the person are fixed (column-level grants)
      time_entries: Table<TimeEntryRow, TimeEntryInsert, Partial<Omit<TimeEntryInsert, "organization_id" | "user_id">>>;
      member_hourly_rates: Table<MemberHourlyRateRow, MemberHourlyRateInsert, Partial<Pick<MemberHourlyRateInsert, "rate_agorot" | "effective_from">>>;
      // BRN-01: the organization is fixed (column-level grants)
      branches: Table<
        BranchRow,
        { organization_id: string; name: string; address?: string | null; phone?: string | null; working_hours?: Json | null; contact_user_id?: string | null; is_active?: boolean },
        { name?: string; address?: string | null; phone?: string | null; working_hours?: Json | null; contact_user_id?: string | null; is_active?: boolean }
      >;
      // APR-01: the organization and the kind are fixed (column-level grants)
      approval_rules: Table<
        ApprovalRuleRow,
        {
          organization_id: string;
          kind: string;
          threshold_bp?: number | null;
          threshold_agorot?: number | null;
          currency?: string;
          requester_roles?: string[];
          approver_kind: string;
          approver_role?: string | null;
          approver_user_id?: string | null;
          is_active?: boolean;
        },
        {
          threshold_bp?: number | null;
          threshold_agorot?: number | null;
          requester_roles?: string[];
          approver_kind?: string;
          approver_role?: string | null;
          approver_user_id?: string | null;
          is_active?: boolean;
        }
      >;
      // APR-02: read only; written by the approval RPCs
      approval_requests: ReadOnlyTable<ApprovalRequestRow>;
      // BRN-01: the organization and the member are fixed
      member_default_branches: Table<
        MemberDefaultBranchRow,
        { organization_id: string; user_id: string; branch_id: string },
        { branch_id?: string }
      >;
      // FLD-11: the organization and the record type are fixed (column-level grants)
      validation_rules: Table<
        ValidationRuleRow,
        { organization_id: string; object_type: string; conditions: Json; message: string; is_active?: boolean },
        { conditions?: Json; message?: string; is_active?: boolean }
      >;
      // MSG-02: the organization is fixed (column-level update grant)
      message_templates: Table<
        MessageTemplateRow,
        {
          organization_id: string;
          name: string;
          channel: string;
          message_type: string;
          subject?: string | null;
          body: string;
          locale?: string;
          is_active?: boolean;
          email_blocks?: Json | null;
        },
        {
          name?: string;
          channel?: string;
          message_type?: string;
          subject?: string | null;
          body?: string;
          locale?: string;
          is_active?: boolean;
          email_blocks?: Json | null;
        }
      >;
      // organization and object type are fixed (column-level update grant)
      record_type_options: Table<
        RecordTypeOptionRow,
        { organization_id: string; object_type: RecordTypeObject; name: string; position?: number; is_active?: boolean },
        { name?: string; position?: number; is_active?: boolean }
      >;
      tags: Table<TagRow, { organization_id: string; name: string; color?: string | null }>;
      field_definitions: Table<
        FieldDefinitionRow,
        {
          organization_id: string;
          object_type: string;
          key: string;
          label: string;
          field_type: string;
          options?: Json;
          is_required?: boolean;
          is_active?: boolean;
          help_text?: string | null;
          position?: number;
          is_unique?: boolean;
          is_read_only?: boolean;
          default_value?: Json | null;
          condition?: Json | null;
          option_colors?: Json;
          link_target?: string | null;
          privacy_class?: string | null;
          computed?: Json | null;
        }
      >;
      saved_views: Table<
        SavedViewRow,
        {
          organization_id: string;
          object_type: string;
          name: string;
          config?: Json;
          scope?: ViewScope;
          owner_id: string;
          team_id?: string | null;
        }
      >;
      forms: Table<
        FormRow,
        {
          organization_id: string;
          // BRN-02
          branch_id?: string | null;
          kind?: FormKind;
          name: string;
          title?: string | null;
          intro?: string | null;
          submit_label?: string | null;
          success_message?: string | null;
          redirect_url?: string | null;
          fields?: Json;
          source_id?: string | null;
          owner_id?: string | null;
          team_id?: string | null;
          assign_mode?: AssignMode;
          is_active?: boolean;
          whatsapp_button?: boolean;
          whatsapp_phone?: string | null;
          whatsapp_text?: string | null;
          callback_choice?: boolean;
          callback_slots_off?: string[];
          channel_choice?: boolean;
          locale_choice?: boolean;
          instant_reply?: boolean;
          opens_ticket?: boolean;
          product_choice?: boolean;
          product_ids?: string[] | null;
          product_category_ids?: string[] | null;
          marketing_consent_channels?: string[];
        },
        {
          name?: string;
          title?: string | null;
          intro?: string | null;
          submit_label?: string | null;
          success_message?: string | null;
          redirect_url?: string | null;
          fields?: Json;
          source_id?: string | null;
          owner_id?: string | null;
          team_id?: string | null;
          assign_mode?: AssignMode;
          is_active?: boolean;
          whatsapp_button?: boolean;
          whatsapp_phone?: string | null;
          whatsapp_text?: string | null;
          callback_choice?: boolean;
          callback_slots_off?: string[];
          channel_choice?: boolean;
          locale_choice?: boolean;
          instant_reply?: boolean;
          opens_ticket?: boolean;
          product_choice?: boolean;
          product_ids?: string[] | null;
          product_category_ids?: string[] | null;
          marketing_consent_channels?: string[];
          // BRN-02
          branch_id?: string | null;
        }
      >;
      // written only by intake_submit()
      form_submissions: ReadOnlyTable<FormSubmissionRow>;
      automations: Table<
        AutomationRow,
        {
          organization_id: string;
          name: string;
          template_key?: string | null;
          is_active?: boolean;
          entity_type: string;
          trigger_type: string;
          trigger_config?: Json;
          conditions?: Json;
          actions: Json;
        },
        {
          name?: string;
          is_active?: boolean;
          trigger_type?: string;
          trigger_config?: Json;
          conditions?: Json;
          actions?: Json;
        }
      >;
      // written only by the automation engine
      automation_runs: ReadOnlyTable<AutomationRunRow>;
      // written only by triggers and platform functions; readable by the organization's admins
      audit_log: ReadOnlyTable<AuditLogRow>;
      notifications: Table<NotificationRow, Record<string, never>, { read_at?: string | null }>;
      support_access_grants: Table<SupportAccessGrantRow, { organization_id: string; expires_at: string }, { revoked_at?: string | null }>;
      // files on records (migration 0019): the path and the uploader are set by trigger; no updates
      files: Table<
        FileRow,
        {
          organization_id: string;
          lead_id?: string | null;
          contact_id?: string | null;
          company_id?: string | null;
          deal_id?: string | null;
          name: string;
          mime_type: string;
          size_bytes: number;
          activity_id?: string | null;
          previous_id?: string | null;
          accounting_document_id?: string | null;
          payment_id?: string | null;
          custom_field_key?: string | null;
          library_item_id?: string | null;
          expense_id?: string | null;
          project_id?: string | null;
          product_id?: string | null;
        },
        Record<string, never>
      >;
      import_jobs: Table<
        ImportJobRow,
        { organization_id: string; entity_type: ImportEntity; file_name: string; duplicate_mode: DuplicateMode; total_rows?: number; maps_company?: boolean; consent_method?: string | null; consent_note?: string | null },
        {
          status?: ImportStatus;
          created_count?: number;
          updated_count?: number;
          skipped_count?: number;
          failed_count?: number;
          finished_at?: string | null;
          undone_at?: string | null;
        }
      >;
      push_subscriptions: Table<
        PushSubscriptionRow,
        // user_id is set by the database from the session
        { endpoint: string; p256dh: string; auth: string; user_agent?: string | null },
        Record<string, never>
      >;
      // read your own row; written through set_notification_settings() (migration 0031)
      notification_settings: ReadOnlyTable<NotificationSettingsRow>;
      // followers of a record (migration 0104, REC-03): insert and delete your own rows, no updates
      record_followers: Table<
        RecordFollowerRow,
        { organization_id: string; lead_id?: string | null; contact_id?: string | null; company_id?: string | null; deal_id?: string | null },
        Record<string, never>
      >;
      // "עדכנו אותי כשזה זמין" (migration plan_waitlist); user_id comes from the session
      plan_waitlist: Table<PlanWaitlistRow, { organization_id: string; plan_key: string }, Record<string, never>>;
      // each user's columns per list (migration 0033); user_id comes from the session
      list_preferences: Table<ListPreferencesRow, { organization_id: string; object_type: string; columns?: Json }, { columns?: Json }>;
      // RPT-03: made through scheduled_report_create; report_key is insert-only
      report_schedules: Table<
        ReportScheduleRow,
        { organization_id: string; report_key: string; period?: string | null; frequency?: string; weekday?: number | null; send_at?: string; enabled?: boolean },
        { period?: string | null; frequency?: string; weekday?: number | null; send_at?: string; enabled?: boolean }
      >;
      // RPT-04 / RPT-05: owners and admins write; created_by comes from the session
      custom_reports: Table<
        CustomReportRow,
        { organization_id: string; name: string; spec: Json; shared_roles?: string[] },
        { name?: string; spec?: Json; shared_roles?: string[] }
      >;
      dashboards: Table<DashboardRow, { organization_id: string; name: string; shared_roles?: string[] }, { name?: string; shared_roles?: string[] }>;
      dashboard_widgets: Table<
        DashboardWidgetRow,
        { organization_id: string; dashboard_id: string; report_id: string; position?: number; width?: number },
        { position?: number; width?: number }
      >;
      // RPT-03: no update; an owner or admin removes anyone, a member themselves
      report_schedule_recipients: Table<ReportScheduleRecipientRow, { organization_id: string; schedule_id: string; user_id: string }, Record<string, never>>;
      // USR-11 / WAB-03: the person's own daily summary setting; no delete
      digest_settings: Table<
        DigestSettingsRow,
        { organization_id: string; enabled?: boolean; send_at?: string; email_reply_forward_off?: boolean; notify_email_kinds?: string[] },
        { enabled?: boolean; send_at?: string; email_reply_forward_off?: boolean; notify_email_kinds?: string[] }
      >;
      companies: Table<CompanyRow, CompanyInsert>;
      contacts: Table<ContactRow, ContactInsert>;
      contact_channels: Table<
        ContactChannelRow,
        { organization_id: string; contact_id: string; kind: "phone" | "email"; label?: ContactPhoneType; value: string; position?: number },
        { label?: ContactPhoneType; value?: string; position?: number }
      >;
      // CON-05: column grants (is_primary is the server's; a link is moved by removing and adding)
      contact_companies: Table<
        ContactCompanyRow,
        { organization_id: string; contact_id: string; company_id: string; title?: string | null },
        { title?: string | null }
      >;
      leads: Table<LeadRow, LeadInsert>;
      // marketing consent (CNS-01): append-only; the browser inserts manual entries only
      consents: Table<
        ConsentRow,
        {
          organization_id: string;
          lead_id?: string | null;
          contact_id?: string | null;
          channel: "email" | "sms" | "whatsapp" | "phone";
          state: "granted" | "denied" | "withdrawn" | "unknown";
          source: "manual";
          wording?: string | null;
          method: string;
          lift_method?: "signed_form" | "written_message" | "recorded_call" | null;
          lift_note?: string | null;
        },
        Record<string, never>
      >;
      deals: Table<DealRow, DealInsert & { import_job_id?: string | null; id?: string }, Partial<Omit<DealInsert, "original_created_on">>>;
      deal_loss_reasons: Table<DealLossReasonRow, { organization_id: string; name: string; position?: number; is_active?: boolean }>;
      // TASK-06: column grants
      task_checklist_items: Table<
        TaskChecklistItemRow,
        { organization_id: string; task_id: string; title: string; position?: number },
        { title?: string; done?: boolean; position?: number }
      >;
      // PLB-01: column grants
      stage_checklist_items: Table<
        StageChecklistItemRow,
        { organization_id: string; stage_id: string; label: string; is_required?: boolean; position?: number },
        { label?: string; is_required?: boolean; position?: number }
      >;
      // PLB-01: no update (untick = delete)
      deal_stage_checks: Table<DealStageCheckRow, { organization_id: string; deal_id: string; item_id: string }, Record<string, never>>;
      // PLB-02: column grants
      call_scripts: Table<
        CallScriptRow,
        { organization_id: string; stage_id?: string | null; kind?: "script" | "objection"; title: string; body: string; position?: number; is_active?: boolean },
        { stage_id?: string | null; kind?: "script" | "objection"; title?: string; body?: string; position?: number; is_active?: boolean }
      >;
      checklist_templates: Table<
        ChecklistTemplateRow,
        { organization_id: string; name: string; steps: string[]; position?: number },
        { name?: string; steps?: string[]; position?: number }
      >;
      // CON-06: column grants (key is server-only)
      contact_relation_types: Table<
        ContactRelationTypeRow,
        { organization_id: string; name: string; reverse_name?: string | null; position?: number; is_active?: boolean },
        { name?: string; reverse_name?: string | null; position?: number; is_active?: boolean }
      >;
      // CON-06: no update (a relation is removed and added again)
      contact_relations: Table<
        ContactRelationRow,
        { organization_id: string; contact_id?: string | null; lead_id?: string | null; related_contact_id: string; type_id: string },
        Record<string, never>
      >;
      // TKT-01: column grants (number, opened_via and the stamps are the server's)
      ticket_categories: Table<
        TicketCategoryRow,
        { organization_id: string; name: string; position?: number; is_active?: boolean },
        { name?: string; position?: number; is_active?: boolean }
      >;
      tickets: Table<
        TicketRow,
        { organization_id: string; subject: string; description?: string | null; contact_id?: string | null; company_id?: string | null; channel?: TicketRow["channel"]; category_id?: string | null; priority?: TicketRow["priority"]; status?: TicketRow["status"]; owner_id?: string | null; team_id?: string | null },
        Partial<{ subject: string; description?: string | null; contact_id?: string | null; company_id?: string | null; channel?: TicketRow["channel"]; category_id?: string | null; priority?: TicketRow["priority"]; status?: TicketRow["status"]; owner_id?: string | null; team_id?: string | null; deleted_at?: string | null }>
      >;
      // TKT-05: written only by public.ticket_survey_public_submit (the customer's answer page)
      ticket_survey_responses: ReadOnlyTable<TicketSurveyResponseRow>;
      ticket_survey_comments: ReadOnlyTable<TicketSurveyCommentRow>;
      // owner (938) ב: the reply log (insert only)
      ticket_replies: Table<
        TicketReplyRow,
        { organization_id: string; ticket_id: string; channel?: TicketReplyRow["channel"]; body?: string | null },
        Record<string, never>
      >;
      // TKT-03: seeded per priority; no delete
      ticket_targets: Table<
        TicketTargetRow,
        { organization_id: string; priority: TicketTargetRow["priority"]; response_minutes?: number | null; resolve_minutes?: number | null },
        { response_minutes?: number | null; resolve_minutes?: number | null }
      >;
      // TKT-04
      ticket_canned_replies: Table<
        TicketCannedReplyRow,
        { organization_id: string; name: string; body: string; position?: number; is_active?: boolean },
        { name?: string; body?: string; position?: number; is_active?: boolean }
      >;
      kb_categories: Table<
        KbCategoryRow,
        { organization_id: string; name: string; position?: number; is_active?: boolean },
        { name?: string; position?: number; is_active?: boolean }
      >;
      kb_articles: Table<
        KbArticleRow,
        { organization_id: string; title: string; body: string; category_id?: string | null; is_published?: boolean },
        { title?: string; body?: string; category_id?: string | null; is_published?: boolean }
      >;
      // TASK-08: column grants (key is server-only; base_type and organization_id fixed once inserted)
      activity_types: Table<
        ActivityTypeRow,
        { organization_id: string; base_type: string; name: string; icon?: string | null; position?: number; is_active?: boolean },
        { name?: string; icon?: string | null; position?: number; is_active?: boolean }
      >;
      // CON-03 follow-up: column grants (key is server-only; organization_id fixed once inserted)
      deal_contact_roles: Table<
        DealContactRoleRow,
        { organization_id: string; name: string; position?: number; is_active?: boolean },
        { name?: string; position?: number; is_active?: boolean }
      >;
      // PRD-04: organization_id is fixed once inserted (column grants)
      product_categories: Table<
        ProductCategoryRow,
        { organization_id: string; name: string; parent_id?: string | null; position?: number },
        { name?: string; parent_id?: string | null; position?: number }
      >;
      // PRD-01: column grants; organization_id is fixed once inserted, archived_at only on update (stamped by trigger)
      products: Table<ProductRow, ProductWrite & { organization_id: string; import_job_id?: string | null }, Partial<ProductWrite> & { archived_at?: string | null }>;
      // PRD-06: column grants; organization_id and product_id are fixed once inserted
      product_costs: Table<
        ProductCostRow,
        { organization_id: string; product_id: string; cost_agorot: number; currency?: string },
        { cost_agorot?: number; currency?: string }
      >;
      // PRD-06 follow-up: column grants; organization_id and deal_line_id are fixed once inserted
      deal_line_costs: Table<
        DealLineCostRow,
        { organization_id: string; deal_line_id: string; cost_agorot: number; currency?: string },
        { cost_agorot?: number; currency?: string }
      >;
      // PL-01: column grants; organization_id is fixed once inserted
      price_lists: Table<
        PriceListRow,
        { organization_id: string; name: string; valid_from?: string | null; valid_to?: string | null; is_active?: boolean; prices_include_vat?: boolean },
        { name?: string; valid_from?: string | null; valid_to?: string | null; is_active?: boolean; prices_include_vat?: boolean }
      >;
      // PL-02: column grants; the list and the product are fixed once inserted; price_includes_vat comes from the list
      // (trigger price_list_lines_vat), never from the client
      price_list_lines: Table<
        PriceListLineRow,
        {
          organization_id: string;
          price_list_id: string;
          product_id: string;
          min_quantity?: number;
          price_agorot?: number | null;
          discount_bp?: number | null;
          currency?: string;
        },
        { min_quantity?: number; price_agorot?: number | null; discount_bp?: number | null; currency?: string }
      >;
      // PRD-09: column grants; the bundle and the part are fixed once inserted
      product_bundle_items: Table<
        ProductBundleItemRow,
        { organization_id: string; bundle_id: string; component_id: string; quantity?: number; position?: number },
        { quantity?: number; position?: number }
      >;
      // QUO-05: column grants; no delete (a row is changed, never removed)
      org_terms: Table<
        OrgTermsRow,
        { organization_id: string; contact_term?: string | null; lead_term?: string | null; deal_term?: string | null },
        { contact_term?: string | null; lead_term?: string | null; deal_term?: string | null }
      >;
      // LEAD-08: column grants; no delete (a module is switched back on, the row stays)
      org_modules: Table<
        OrgModulesRow,
        { organization_id: string; leads_enabled?: boolean; companies_enabled?: boolean; orders_enabled?: boolean; orders_offer_closed_at?: string | null; expenses_enabled?: boolean; projects_enabled?: boolean; tickets_enabled?: boolean },
        { leads_enabled?: boolean; companies_enabled?: boolean; orders_enabled?: boolean; orders_offer_closed_at?: string | null; expenses_enabled?: boolean; projects_enabled?: boolean; tickets_enabled?: boolean }
      >;
      // CON-11: column grants (the two thresholds); no delete
      customer_status_settings: Table<
        CustomerStatusSettingsRow,
        { organization_id: string; dormant_months?: number; former_months?: number },
        { dormant_months?: number; former_months?: number }
      >;
      // MSG-06 / MSG-05: column grants (the window and the caps); no delete
      org_message_settings: Table<
        OrgMessageSettingsRow,
        {
          organization_id: string;
          window_from?: string;
          window_until?: string;
          skip_rest_days?: boolean;
          monthly_cap_email?: number | null;
          monthly_cap_sms?: number | null;
          monthly_cap_whatsapp?: number | null;
          meeting_confirm?: boolean;
          meeting_remind_day?: boolean;
          meeting_remind_hour?: boolean;
          instant_reply_default?: boolean;
          email_tracking?: boolean;
          email_reply_forward?: boolean;
          campaign_click_site?: boolean;
          campaign_click_links?: string[];
          whatsapp_auto_reply?: boolean;
          whatsapp_auto_reply_text?: string | null;
          whatsapp_auto_reply_menu?: Json;
          sms_sender_name?: string | null;
        },
        {
          window_from?: string;
          window_until?: string;
          skip_rest_days?: boolean;
          monthly_cap_email?: number | null;
          monthly_cap_sms?: number | null;
          monthly_cap_whatsapp?: number | null;
          meeting_confirm?: boolean;
          meeting_remind_day?: boolean;
          meeting_remind_hour?: boolean;
          instant_reply_default?: boolean;
          email_tracking?: boolean;
          email_reply_forward?: boolean;
          campaign_click_site?: boolean;
          campaign_click_links?: string[];
          whatsapp_auto_reply?: boolean;
          whatsapp_auto_reply_text?: string | null;
          whatsapp_auto_reply_menu?: Json;
          sms_sender_name?: string | null;
        }
      >;
      // PKG-03: column grants (the two numbers); no delete
      punch_card_alert_settings: Table<
        PunchCardAlertSettingsRow,
        { organization_id: string; low_entries?: number; expiry_days?: number; customer_messages?: boolean; notices_to?: string },
        { low_entries?: number; expiry_days?: number; customer_messages?: boolean; notices_to?: string }
      >;
      // DOC-05: column grants (the defaults); the connection is written only by its functions; no delete
      invoice_provider_settings: Table<
        InvoiceProviderSettingsRow,
        { organization_id: string; default_doc_type?: string; locale?: string; provider_sends_email?: boolean },
        { default_doc_type?: string; locale?: string; provider_sends_email?: boolean }
      >;
      // MNY-04 (285) ג: column grants (the switches and the numbers); no delete
      anomaly_alert_settings: Table<AnomalyAlertSettingsRow, { organization_id: string } & AnomalyAlertSettingsValues, AnomalyAlertSettingsValues>;
      // RET-02: column grants (enabled_at is the server's); no delete
      review_request_settings: Table<
        ReviewRequestSettingsRow,
        { organization_id: string; enabled?: boolean; review_url?: string | null; on_deal_won?: boolean; on_meeting_held?: boolean; delay_days?: number },
        { enabled?: boolean; review_url?: string | null; on_deal_won?: boolean; on_meeting_held?: boolean; delay_days?: number }
      >;
      // HEB-09: column grants (paused, reason); the stamps are the server's; no delete
      org_sending_pauses: Table<
        OrgSendingPausesRow,
        { organization_id: string; paused?: boolean; reason?: string | null },
        { paused?: boolean; reason?: string | null }
      >;
      // USR-15: column grants (hours); setting hours needs the plan key access_restrictions; no delete
      org_sign_in_hours: Table<OrgSignInHoursRow, { organization_id: string; hours?: Json | null }, { hours?: Json | null }>;
      // AI-01: column grants (the switch); no delete
      ai_settings: Table<
        AiSettingsRow,
        { organization_id: string; enabled?: boolean; tone?: AiSettingsRow["tone"]; tone_note?: string | null; knowledge_text?: string | null },
        { enabled?: boolean; tone?: AiSettingsRow["tone"]; tone_note?: string | null; knowledge_text?: string | null }
      >;
      // AI-02: written only by public.ai_credit_take / ai_usage_finish
      ai_usage_log: ReadOnlyTable<AiUsageLogRow>;
      // RET-04: insert (business, contact, form) and revoke only
      referral_links: Table<ReferralLinkRow, { organization_id: string; contact_id: string; form_id: string }, { revoked_at?: string }>;
      // RET-03: column grants (switch, period); no delete
      nps_settings: Table<
        NpsSettingsRow,
        { organization_id: string; enabled?: boolean; interval_months?: number },
        { enabled?: boolean; interval_months?: number }
      >;
      // RET-03: insert and delete only (never updated)
      nps_responses: Table<NpsResponseRow, { organization_id: string; contact_id: string; score: number; responded_on?: string }, Record<string, never>>;
      // RET-03 follow-up (owner (976) ב): written only by public.nps_public_submit (the customer's answer page)
      nps_response_comments: ReadOnlyTable<NpsResponseCommentRow>;
      // PRK-06: column grants (the officer); no delete
      org_privacy_settings: Table<
        OrgPrivacySettingsRow,
        { organization_id: string; privacy_officer_id?: string | null },
        { privacy_officer_id?: string | null }
      >;
      // PRK-02: server-written (no insert or delete grant); owners/admins update these columns only
      privacy_requests: Table<
        PrivacyRequestRow,
        never,
        {
          status?: PrivacyRequestStatus;
          verify_method?: PrivacyVerifyMethod | null;
          verify_note?: string | null;
          refusal_reason?: string | null;
          lead_id?: string | null;
          contact_id?: string | null;
        }
      >;
      // ORD-01: column grants; a person inserts a manual draft; status is the only state column a person writes
      orders: Table<OrderRow, OrderWrite & { organization_id: string; deal_id?: string | null; currency?: string }, OrderWrite & { status?: OrderStatus }>;
      // ORD-01: column grants; the order, the kind and the product are fixed once inserted; a draft's lines only
      order_lines: Table<
        OrderLineRow,
        OrderLineWrite & { organization_id: string; order_id: string; name: string; kind?: "item" | "group"; product_id?: string | null; currency?: string },
        OrderLineWrite
      >;
      // PAY-01: column grants; the links never change by hand, corrections and cancelling are for owners and admins; no delete
      // COL-05: column grants; a person sets a hold and lifts it, nothing else (no delete)
      customer_holds: Table<
        CustomerHoldRow,
        { organization_id: string; contact_id?: string | null; company_id?: string | null; reason: string },
        { cleared_at?: string | null }
      >;
      // DSC-03: column grants; the code is fixed once inserted
      coupons: Table<CouponRow, CouponWrite & { organization_id: string; code: string; name: string; currency?: string }, CouponWrite>;
      // PL-04: column grants; the customer and the product are fixed once inserted
      customer_prices: Table<
        CustomerPriceRow,
        CustomerPriceWrite & { organization_id: string; product_id: string; contact_id?: string | null; company_id?: string | null; currency?: string },
        CustomerPriceWrite
      >;
      // COL-03: server only (no client write grant)
      payment_promise_documents: ReadOnlyTable<PaymentPromiseDocumentRow>;
      // COL-03: column grants; the subject never changes; a promise is removed by delete
      // SUB-01..05
      recurring_billings: Table<
        RecurringBillingRow,
        {
          organization_id: string;
          contact_id?: string | null;
          company_id?: string | null;
          deal_id?: string | null;
          name: string;
          cycle: "monthly" | "quarterly" | "yearly";
          start_date: string;
          billing_day: number;
          end_date?: string | null;
          commitment_months?: number;
          prices_include_vat?: boolean;
        },
        {
          name?: string;
          billing_day?: number;
          end_date?: string | null;
          commitment_months?: number;
          status?: "active" | "paused" | "cancelled";
          cancel_reason?: string | null;
        }
      >;
      recurring_billing_lines: Table<
        RecurringBillingLineRow,
        {
          organization_id: string;
          billing_id: string;
          position?: number;
          product_id?: string | null;
          description: string;
          quantity?: number;
          unit_price_agorot?: number;
          discount_bp?: number | null;
          discount_agorot?: number | null;
          vat_exempt?: boolean;
          price_source?: "product" | "price_list" | "manual";
          price_list_id?: string | null;
          currency?: string;
        },
        {
          position?: number;
          description?: string;
          quantity?: number;
          unit_price_agorot?: number;
          discount_bp?: number | null;
          discount_agorot?: number | null;
          vat_exempt?: boolean;
          price_source?: "product" | "price_list" | "manual";
          price_list_id?: string | null;
        }
      >;
      recurring_billing_cycles: Table<RecurringBillingCycleRow, Record<string, never>, { accounting_document_id?: string | null; status?: "due" | "documented" | "skipped" }>;
      // server written
      recurring_billing_events: ReadOnlyTable<RecurringBillingEventRow>;
      // SUB-06..08: server written
      recurring_charge_methods: ReadOnlyTable<RecurringChargeMethodRow>;
      recurring_charges: ReadOnlyTable<RecurringChargeRow>;
      payment_promises: Table<
        PaymentPromiseRow,
        {
          organization_id: string;
          document_id?: string | null;
          contact_id?: string | null;
          company_id?: string | null;
          promised_date: string;
          note?: string | null;
        },
        { promised_date?: string; note?: string | null }
      >;
      // PAY-03: server only (no client write grant)
      payment_credit_companies: ReadOnlyTable<PaymentCreditCompanyRow>;
      customer_credit_totals: ReadOnlyTable<CustomerCreditTotalRow>;
      // BAL-02: server only (no client write grant)
      debt_document_customers: ReadOnlyTable<DebtDocumentCustomerRow>;
      customer_debt_totals: ReadOnlyTable<CustomerDebtTotalRow>;
      payments: Table<
        PaymentRow,
        {
          organization_id: string;
          deal_id?: string | null;
          contact_id?: string | null;
          order_id?: string | null;
          amount_agorot: number;
          currency?: string;
          paid_on?: string;
          method: string;
          installments?: number | null;
          reference?: string | null;
          note?: string | null;
          status?: string;
          cheque_number?: string | null;
          cheque_bank?: string | null;
          cheque_bank_name?: string | null;
          cheque_branch?: string | null;
          cheque_account?: string | null;
          cheque_due_date?: string | null;
          cheque_status?: string | null;
          is_advance?: boolean;
          advance_quote_id?: string | null;
          advance_order_id?: string | null;
        },
        {
          amount_agorot?: number;
          paid_on?: string;
          method?: string;
          installments?: number | null;
          reference?: string | null;
          note?: string | null;
          status?: string;
          cancel_reason?: string | null;
          cheque_number?: string | null;
          cheque_bank?: string | null;
          cheque_bank_name?: string | null;
          cheque_branch?: string | null;
          cheque_account?: string | null;
          cheque_due_date?: string | null;
          cheque_status?: string | null;
          cheque_unbounce_reason?: string | null;
          is_advance?: boolean;
          advance_quote_id?: string | null;
          advance_order_id?: string | null;
        }
      >;
      // DOC-01: column grants; a person records and cancels, nothing else (no delete)
      accounting_documents: Table<
        AccountingDocumentRow,
        {
          organization_id: string;
          // BRN-01: set when the document is recorded (insert-only grant)
          branch_id?: string | null;
          deal_id?: string | null;
          contact_id?: string | null;
          order_id?: string | null;
          proforma_id?: string | null;
          company_id?: string | null;
          due_date?: string | null;
          doc_type: string;
          number?: string | null;
          doc_date?: string;
          amount_agorot: number;
          currency?: string;
          // DOC-02: insert only
          allocation_number?: string | null;
          net_agorot?: number | null;
          vat_agorot?: number | null;
          vat_rate_bp?: number | null;
          quote_id?: string | null;
          original_document_id?: string | null;
        },
        { status?: string; cancel_reason?: string | null; proforma_id?: string | null; due_date?: string | null }
      >;
      // DOC-02: insert only, in the transaction that recorded the document (public.accounting_document_record); no update or delete
      accounting_document_lines: Table<
        AccountingDocumentLineRow,
        {
          organization_id: string;
          document_id: string;
          position?: number;
          description: string;
          quantity?: number;
          unit_price_agorot?: number;
          discount_agorot?: number;
          vat_exempt?: boolean;
        },
        Record<string, never>
      >;
      // PAY-02: column grants; recorders allocate, owners and admins change the amount or undo (no delete)
      payment_allocations: Table<
        PaymentAllocationRow,
        { organization_id: string; payment_id: string; document_id: string; amount_agorot: number; currency?: string },
        { amount_agorot?: number; removed_at?: string | null }
      >;
      // LNK-02: column grants; whoever records payments creates a link and cancels a pending one (no delete)
      payment_links: Table<
        PaymentLinkRow,
        {
          organization_id: string;
          quote_id?: string | null;
          order_id?: string | null;
          accounting_document_id?: string | null;
          contact_id?: string | null;
          amount_agorot: number;
          currency?: string;
          max_installments?: number;
          expires_on: string;
          provider: string;
        },
        { status?: string }
      >;
      // PAY-08: column grants; owners and admins refund and cancel a refund (no delete)
      payment_refunds: Table<
        PaymentRefundRow,
        {
          organization_id: string;
          payment_id: string;
          amount_agorot: number;
          currency?: string;
          refunded_on?: string;
          method: string;
          reference?: string | null;
          note?: string | null;
          credit_document_id?: string | null;
        },
        { status?: string; cancel_reason?: string | null }
      >;
      // GAP-12: column grants; recorders offset, owners and admins change the amount or undo (no delete)
      opening_credit_allocations: Table<
        OpeningCreditAllocationRow,
        { organization_id: string; credit_document_id: string; document_id: string; amount_agorot: number; currency?: string },
        { amount_agorot?: number; removed_at?: string | null }
      >;
      // ORD-07: column grants; the server numbers and stamps a delivery
      order_deliveries: Table<
        OrderDeliveryRow,
        { organization_id: string; order_id: string; status?: string; carrier?: string | null; tracking_number?: string | null; tracking_url?: string | null },
        { status?: string; carrier?: string | null; tracking_number?: string | null; tracking_url?: string | null }
      >;
      order_delivery_lines: Table<OrderDeliveryLineRow, { organization_id: string; delivery_id: string; order_line_id: string; quantity: number }, { quantity?: number }>;
      // ORD-04: column grants; the order is fixed once inserted
      order_payment_steps: Table<
        OrderPaymentStepRow,
        { organization_id: string; order_id: string; position?: number; name: string; percent_bp: number; due_date?: string | null; milestone?: string | null },
        { position?: number; name?: string; percent_bp?: number; due_date?: string | null; milestone?: string | null }
      >;
      quote_designs: Table<QuoteDesignDbRow, QuoteDesignWrite & { organization_id: string }, QuoteDesignWrite>;
      // QUO-04: column grants; the VAT mode is set when the template is made
      quote_templates: Table<
        QuoteTemplateRow,
        { organization_id: string; name: string; notes?: string | null; terms?: string | null; prices_include_vat?: boolean; currency?: string },
        { name?: string; notes?: string | null; terms?: string | null }
      >;
      // QUO-04: column grants; the template, the kind and the product are fixed once inserted
      quote_template_lines: Table<
        QuoteTemplateLineRow,
        QuoteTemplateLineWrite & { organization_id: string; template_id: string; name: string; kind?: string; product_id?: string | null; currency?: string },
        QuoteTemplateLineWrite
      >;
      // QUO-01: column grants; the deal is fixed once inserted; status and the totals are the server's
      quotes: Table<QuoteRow, QuoteWrite & { organization_id: string; title: string; deal_id?: string | null }, QuoteWrite>;
      // QUO-02: column grants; the quote, the kind and the product are fixed once inserted
      quote_lines: Table<
        QuoteLineRow,
        QuoteLineWrite & { organization_id: string; quote_id: string; name: string; kind?: string; product_id?: string | null },
        QuoteLineWrite
      >;
      // GAP-09: column grants; the quote is fixed once inserted
      quote_decisions: ReadOnlyTable<QuoteDecisionRow>;
      // ORD-05: no client writes
      order_decisions: ReadOnlyTable<OrderDecisionRow>;
      // SGN-02: no client writes
      signature_documents: ReadOnlyTable<SignatureDocumentRow>;
      signature_signatures: ReadOnlyTable<SignatureSignatureRow>;
      quote_views: ReadOnlyTable<QuoteViewRow>;
      // PRV-05: no client writes
      record_views: ReadOnlyTable<RecordViewRow>;
      // FLD-12 (owner (542) ב, (543) ב): written by the server only
      computed_field_states: ReadOnlyTable<ComputedFieldStateRow>;
      stored_formula_values: ReadOnlyTable<StoredFormulaValueRow>;
      stored_rollup_values: ReadOnlyTable<StoredComputedRow>;
      library_links: ReadOnlyTable<LibraryLinkRow>;
      // MSG-03: no client writes
      messages: ReadOnlyTable<MessageRow>;
      // WA-03: no client writes
      whatsapp_messages: ReadOnlyTable<WhatsAppMessageRow>;
      email_messages: ReadOnlyTable<EmailMessageRow>;
      site_chat_messages: ReadOnlyTable<SiteChatMessageRow>;
      conversation_states: Table<ConversationStateRow, Record<string, never>, { assigned_to?: string | null; status?: string }>;
      // WA-04: owners and admins write the content of a draft or a rejected template (column grants)
      whatsapp_cloud_templates: Table<
        WhatsAppCloudTemplateRow,
        { organization_id: string; name: string; language: string; category: string; body: string; meeting_link_button?: boolean; button_text?: string | null },
        {
          name?: string;
          language?: string;
          category?: string;
          body?: string;
          punch_card_kind?: string | null;
          automatic_kind?: string | null;
          meeting_link_button?: boolean;
          button_text?: string | null;
        }
      >;
      // PKG-01, PKG-02: written only by the punch_card_* functions and the meetings trigger
      punch_cards: ReadOnlyTable<PunchCardRow>;
      punch_card_uses: ReadOnlyTable<PunchCardUseRow>;
      // CNS-06: written through functions only
      consent_blocklist: ReadOnlyTable<ConsentBlocklistRow>;
      quote_payment_steps: Table<
        QuotePaymentStepRow,
        { organization_id: string; quote_id: string; position?: number; name: string; percent_bp: number; due_date?: string | null; milestone?: string | null },
        { position?: number; name?: string; percent_bp?: number; due_date?: string | null; milestone?: string | null }
      >;
      // DLI-01: column grants; the deal and the product are fixed once inserted; price_includes_vat may be sent on
      // insert only (it must match the deal's mode); the totals and the copied names come from the server
      deal_lines: Table<
        DealLineRow,
        {
          organization_id: string;
          deal_id: string;
          position?: number;
          product_id?: string | null;
          description: string;
          quantity?: number;
          unit_price_agorot?: number;
          discount_bp?: number | null;
          discount_agorot?: number | null;
          price_includes_vat?: boolean;
          // a free line only; a product line's comes from the product (trigger deal_lines_check)
          vat_exempt?: boolean;
          price_source?: string;
          price_list_id?: string | null;
          customer_price_id?: string | null;
          currency?: string;
          // a free line only; a product line's comes from the product (trigger deal_lines_billing)
          billing?: string | null;
          bundle_display?: string | null;
        },
        {
          position?: number;
          description?: string;
          quantity?: number;
          unit_price_agorot?: number;
          discount_bp?: number | null;
          discount_agorot?: number | null;
          vat_exempt?: boolean;
          price_source?: string;
          price_list_id?: string | null;
          customer_price_id?: string | null;
          currency?: string;
          billing?: string | null;
          bundle_display?: string | null;
        }
      >;
      product_units: Table<ProductUnitRow, { organization_id: string; name: string; position?: number }, { name?: string; position?: number }>;
      // GOL-01: who, period and metric are fixed once inserted; only the target changes (column-level update grant)
      goals: Table<
        GoalRow,
        { organization_id: string; scope: string; user_id?: string | null; team_id?: string | null; period: string; period_start: string; metric: string; target: number },
        { target?: number }
      >;
      // CON-03: only the role changes (column-level update grant)
      deal_contacts: Table<
        DealContactRow,
        { organization_id: string; deal_id: string; contact_id: string; role?: string | null; role_id?: string | null },
        { role?: string | null; role_id?: string | null }
      >;
      activities: Table<ActivityRow, ActivityInsert, ActivityUpdate>;
      tasks: Table<TaskRow, TaskInsert & { import_job_id?: string | null }, Partial<TaskInsert>>;
      meetings: Table<MeetingRow, MeetingInsert, MeetingUpdate>;
      meeting_types: Table<MeetingTypeRow, MeetingTypeInsert, Partial<Omit<MeetingTypeInsert, "organization_id">>>;
      // CAL-17: column grants; a link has no update
      calendar_resources: Table<CalendarResourceRow, CalendarResourceInsert, Partial<Omit<CalendarResourceInsert, "organization_id">>>;
      meeting_resources: Table<MeetingResourceRow, { organization_id: string; meeting_id: string; resource_id: string }, Record<string, never>>;
      booking_pages: Table<BookingPageRow, BookingPageInsert, Partial<Omit<BookingPageInsert, "organization_id">>>;
      booking_waitlist_entries: Table<BookingWaitlistEntryRow, Record<string, never>, { status?: string }>;
      // PKG-04: column grants; no delete
      cancellation_policies: Table<
        CancellationPolicyRow,
        { organization_id: string; enabled?: boolean; late_hours?: number; late_cancel_action?: string; no_show_action?: string; fee_agorot?: number | null },
        { enabled?: boolean; late_hours?: number; late_cancel_action?: string; no_show_action?: string; fee_agorot?: number | null }
      >;
      // PKG-04: server written
      meeting_policy_events: ReadOnlyTable<MeetingPolicyEventRow>;
      // PKG-05: insert and update grants on a few columns; no delete
      class_enrollments: Table<
        ClassEnrollmentRow,
        { organization_id: string; meeting_id: string; lead_id?: string | null; contact_id?: string | null },
        { status?: string; attendance?: string | null }
      >;
      booking_team_optouts: Table<BookingTeamOptoutRow, BookingTeamOptoutInsert, Record<string, never>>;
      segments: Table<SegmentRow, SegmentInsert, { name?: string; filter?: Json | null }>;
      segment_members: Table<SegmentMemberRow, SegmentMemberInsert, Record<string, never>>;
      campaigns: Table<CampaignRow, CampaignInsert, CampaignWrite>;
      campaign_recipients: ReadOnlyTable<CampaignRecipientRow>;
      sequences: Table<SequenceRow, SequenceInsert, SequenceWrite>;
      sequence_enrollments: ReadOnlyTable<SequenceEnrollmentRow>;
      // SEG-03: owners, admins and managers write; everyone in the business reads; column grants
      // LIB-01: the content library (kind is set on insert only)
      expense_categories: Table<ExpenseCategoryRow, ExpenseCategoryWrite & { organization_id: string; name: string }, ExpenseCategoryWrite>;
      expenses: Table<ExpenseRow, ExpenseWrite & { organization_id: string; spent_on: string; amount_agorot: number; currency?: string }, ExpenseWrite>;
      library_categories: Table<LibraryCategoryRow, LibraryCategoryWrite & { organization_id: string; name: string }, LibraryCategoryWrite>;
      library_items: Table<LibraryItemRow, LibraryItemWrite & { organization_id: string; kind: LibraryItemKind; title: string }, LibraryItemWrite>;
      ad_platform_settings: Table<AdPlatformSettingsRow, AdPlatformSettingsWrite & { organization_id: string }, AdPlatformSettingsWrite>;
      ad_event_mappings: Table<
        AdEventMappingRow,
        { organization_id: string; platform: string; trigger_kind: string; status_id?: string | null; stage_id?: string | null; event_name: string; is_active?: boolean },
        { event_name?: string; is_active?: boolean }
      >;
      ad_spend_days: ReadOnlyTable<AdSpendDayRow>;
      campaign_costs: Table<CampaignCostRow, CampaignCostWrite & { organization_id: string; month: string; amount_agorot: number; currency?: string }, CampaignCostWrite>;
      // BIZ-02: column grants (token is made by the database; the form by the card's trigger)
      business_cards: Table<BusinessCardRow, BusinessCardWrite & { organization_id: string; user_id: string }, BusinessCardWrite>;
      // BIZ-01: owners and admins only; column grants (token made by the database, the form by the page's trigger); no delete
      business_pages: Table<BusinessPageRow, BusinessPageWrite & { organization_id: string }, BusinessPageWrite>;
      // BIZ-05: record_type is insert-only; key and draft_wording are server only
      prefill_forms: Table<
        PrefillFormRow,
        { organization_id: string; name: string; record_type: string; title: string; intro?: string | null; fields: string[]; is_active?: boolean },
        { name?: string; title?: string; intro?: string | null; fields?: string[]; is_active?: boolean }
      >;
      // BIZ-03: owners and admins only; column grants (token made by the database)
      // INT-02: owners and admins only; column grants (status, secret_set_at and the error are server-kept)
      meta_lead_forms: Table<
        MetaLeadFormRow,
        MetaLeadFormWrite & { organization_id: string; integration_id: string; meta_form_id?: string | null; name: string },
        MetaLeadFormWrite
      >;
      integration_events: ReadOnlyTable<IntegrationEventRow>;
      // DOC-16: owners and admins read; no client writes
      invoice_provider_events: ReadOnlyTable<InvoiceProviderEventRow>;
      invoice_document_inbox: ReadOnlyTable<InvoiceDocumentInboxRow>;
      integrations: Table<IntegrationRow, { organization_id: string; provider: string; external_id?: string | null; name: string; config?: Json }, IntegrationWrite>;
      // SPD-07: owners and admins only; column grants (token made by the database; the form by the widget's trigger)
      site_widgets: Table<SiteWidgetRow, SiteWidgetWrite & { organization_id: string; name: string }, SiteWidgetWrite>;
      landing_pages: Table<LandingPageRow, LandingPageWrite & { organization_id: string; name: string; headline: string }, LandingPageWrite>;
      qr_codes: Table<QrCodeRow, QrCodeWrite & { organization_id: string; name: string; target_kind: string }, QrCodeWrite>;
      meeting_participants: Table<MeetingParticipantRow, { organization_id: string; meeting_id: string; user_id: string }, Record<string, never>>;
      org_calendar_settings: Table<OrgCalendarSettingsRow, OrgCalendarSettingsWrite & { organization_id: string }, OrgCalendarSettingsWrite>;
      // FLD-08: the card layout per record type; no row = the default layout; no delete grant
      card_layouts: Table<CardLayoutRow, { organization_id: string; object_type: string; groups?: Json }, { groups?: Json }>;
      // LEAD-05: owners and admins write; everyone in the business reads
      lead_score_rules: Table<
        LeadScoreRuleRow,
        { organization_id: string; field: string; op: string; value?: string | null; points: number; position?: number; is_active?: boolean },
        { points?: number; position?: number; is_active?: boolean }
      >;
      // DQL-01: the important fields per record type; seeded per organization, no delete grant
      completeness_settings: Table<CompletenessSettingsRow, { organization_id: string; object_type: string; fields?: string[] }, { fields?: string[] }>;
      // CAP-09: the user is inserted once; the dates, kind and deputy change (column-level update grant; HEB-08)
      member_leaves: Table<
        MemberLeaveRow,
        { organization_id: string; user_id: string; starts_on: string; ends_on: string; kind?: string | null; deputy_id?: string | null },
        { starts_on?: string; ends_on?: string; kind?: string | null; deputy_id?: string | null }
      >;
      // LEAD-06: clients insert the identity columns once and update only the target
      conversion_field_maps: Table<
        ConversionFieldMapRow,
        { organization_id: string; lead_field_id: string; target_type: string; mode?: string; target_field_id?: string | null },
        { mode?: string; target_field_id?: string | null }
      >;
      org_document_settings: Table<OrgDocumentSettingsRow, OrgDocumentSettingsWrite & { organization_id: string }, OrgDocumentSettingsWrite>;
      lead_response_settings: Table<LeadResponseSettingsRow, LeadResponseSettingsWrite & { organization_id: string }, LeadResponseSettingsWrite>;
      number_sequences: Table<NumberSequenceRow, NumberSequenceUpdate & { organization_id: string; kind: string }, NumberSequenceUpdate>;
      lead_distribution_settings: Table<LeadDistributionSettingsRow, LeadDistributionSettingsWrite & { organization_id: string }, LeadDistributionSettingsWrite>;
      lead_routing_rules: Table<LeadRoutingRuleRow, LeadRoutingRuleWrite & { organization_id: string }, LeadRoutingRuleWrite>;
      org_bank_details: Table<OrgBankDetailsRow, OrgBankDetailsWrite & { organization_id: string }, OrgBankDetailsWrite>;
      vat_rates: Table<VatRateRow, Record<string, never>, Record<string, never>>;
      exchange_rates: Table<ExchangeRateRow, Record<string, never>, Record<string, never>>;
      subprocessors: Table<SubprocessorRow, Record<string, never>, Record<string, never>>;
      // PRM-01: read only; written by set_member_permissions()
      member_permissions: Table<MemberPermissionsRow, Record<string, never>, Record<string, never>>;
      support_requests: Table<
        SupportRequestRow,
        {
          organization_id: string;
          category: string;
          subject: string;
          message: string;
          page_path?: string | null;
        },
        Record<string, never>
      >;
      // IMP-04: insert only (the person's own order); no update or delete
      background_requests: Table<
        BackgroundRequestRow,
        {
          organization_id: string;
          kind: string;
          entity_type?: string | null;
          file_name?: string | null;
          total_rows?: number | null;
          duplicate_mode?: string | null;
        },
        Record<string, never>
      >;
    };
    Views: { [_ in never]: never };
    Functions: {
      // OPS-05: the uptime route's check, called with the anon key; answers true and reads nothing
      health_check: { Args: Record<string, never>; Returns: boolean };
      // LND-13: the public fields of available and coming-soon plans for the landing page's price list (anon and authenticated)
      plans_public: { Args: Record<string, never>; Returns: Json };
      // USR-13: the sign-in lockout (service_role; keyed hashes only)
      login_guard: { Args: { p_email_hash: string | null; p_ip_hash: string | null; p_event: string; p_email_window?: string | null; p_ip_window?: string | null }; Returns: Json };
      // LND-13: the landing page's "notify me" (service_role) and its platform reads
      landing_waitlist_submit: { Args: { p_email: string; p_plan: string; p_consent: boolean; p_wording_version: string; p_ip_hash: string | null }; Returns: Json };
      platform_landing_waitlist_counts: { Args: Record<string, never>; Returns: Json };
      platform_landing_waitlist: { Args: { p_plan: string }; Returns: Json };
      // LND-13 sender (owner (491) א, service_role only): the waitlist.send claim ([{id, lease, kind, payload, attempt}], no
      // business), the composer on the live lease ({to, plan_key, plan_name, unsubscribe_token} or {refused}), the provider's
      // answer ('sent' | 'ended' | 'stale' | 'gone') and the stop link ({status: listed|removed|not_found, plan} or {rate_limited})
      waitlist_claim_jobs: { Args: { p_limit?: number; p_lease_seconds?: number }; Returns: Json };
      waitlist_job_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      waitlist_job_sent: { Args: { p_job: string; p_lease: string; p_sent?: boolean; p_code?: string | null }; Returns: string };
      landing_waitlist_stop: { Args: { p_token: string; p_ip_hash?: string | null; p_stop?: boolean }; Returns: Json };
      // LND-14: service_role only; counts a landing-page event ({counted}); kind visit|signup_click|signup
      landing_event: { Args: { p_kind: string; p_source: string; p_ip_hash: string | null }; Returns: Json };
      // LND-14: the platform screen ({from, to, days, rows: [{day, source, visits, signup_clicks, signups}]}); owner/support/readonly
      platform_landing_measurement: { Args: { p_days?: number }; Returns: Json };
      create_organization: {
        Args: { p_name: string; p_industry?: string | null; p_team_size?: string | null; p_phone?: string | null };
        Returns: string;
      };
      create_invitation: {
        Args: { p_organization_id: string; p_email: string; p_role?: MembershipRole };
        // the raw token, shown once
        Returns: string;
      };
      accept_invitation: {
        Args: { p_token: string };
        Returns: string;
      };
      transfer_ownership: {
        Args: { p_organization_id: string; p_new_owner: string };
        Returns: undefined;
      };
      // service-role only (the app's intake routes)
      // CAP-01 (migration 0054): what the hosted form shows; service_role only
      intake_form: { Args: { p_token: string }; Returns: Json };
      intake_submit: {
        Args: {
          p_token: string;
          p_kind: FormKind;
          p_payload: Json;
          p_ip_hash?: string | null;
          p_user_agent?: string | null;
          p_is_spam?: boolean;
        };
        Returns: Json;
      };
      // reports (migration 0011): security invoker, RLS decides what is counted; all return jsonb
      report_leads_by_source: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null; p_branch?: string | null }; Returns: Json };
      report_funnel: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null; p_pipeline?: string | null; p_branch?: string | null }; Returns: Json };
      report_response_time: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null; p_branch?: string | null }; Returns: Json };
      report_response_breakdown: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null; p_branch?: string | null }; Returns: Json };
      report_rep_performance: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_branch?: string | null }; Returns: Json };
      report_activity: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null }; Returns: Json };
      report_forecast: { Args: { p_org: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      report_meetings: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null }; Returns: Json };
      report_lost_reasons: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      report_cycle_length: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null; p_branch?: string | null }; Returns: Json };
      report_stuck_deals: { Args: { p_org: string; p_pipeline?: string | null; p_owner?: string | null; p_days?: number }; Returns: Json };
      // DEAL-02: report_stuck_deals' rows for the listed deals, no cap
      deal_attention: { Args: { p_org: string; p_deals: string[] }; Returns: Json };
      report_revenue: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null; p_branch?: string | null }; Returns: Json };
      // RPT-01: the won deals' lines by product and billing
      report_revenue_by_product: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      // SEG-02: revenue of won deals by first source and campaign
      report_revenue_by_source: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      // RPT-01: new recurring revenue (MRR) of the recurring deals won in the period (from/to: business days, inclusive)
      report_recurring_revenue: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      report_campaign_roi: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // DLI-06
      report_revenue_by_category: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      // BAL-01: the customer's ledger (invoker; {"allowed": false} without the keys or membership)
      customer_ledger: { Args: { p_org: string; p_contact: string | null; p_company: string | null; p_from: string; p_to: string }; Returns: Json };
      // BAL-02: the customer's open and overdue debt for the card (invoker; BAL-01's rights and partial rule)
      customer_debt_summary: { Args: { p_org: string; p_contact: string | null; p_company: string | null }; Returns: Json };
      // BAL-05 (security invoker): a company group's combined balance; plan key group_balance
      company_group_balance: { Args: { p_org: string; p_company: string }; Returns: Json };
      customer_money_columns: { Args: { p_org: string; p_kind: string; p_ids: string[] }; Returns: Json };
      report_gross_profit: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      // EXP-02 (security invoker): won deals' revenue, product costs, direct expenses and profit; {allowed:false} without cost rights or `expenses`
      deal_profit_report: { Args: { p_org: string; p_from: string; p_to: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      deal_profitability: { Args: { p_org: string; p_deal: string }; Returns: Json };
      // CON-06
      report_referrals: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // QUO-17
      // TKT-06
      report_tickets: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null; p_category?: string | null }; Returns: Json };
      report_quotes: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null }; Returns: Json };
      report_summary: {
        Args: { p_org: string; p_from: string; p_to: string; p_prev_from: string; p_prev_to: string; p_owner?: string | null };
        Returns: Json;
      };
      // GOL-04: forecast against the goal (migration goal_forecast)
      // DQL-01 (security invoker): [{ id, score, missing }] and { total, rows: [{ id, name, score, missing }] }
      // LEAD-06: the whole conversion mapping screen in one transaction (security invoker)
      save_conversion_field_map: {
        Args: { p_org: string; p_map: Array<{ lead_field_id: string; target_type: string; choice: string }> };
        Returns: { changed: number };
      };
      record_completeness: { Args: { p_org: string; p_type: string; p_ids: string[] }; Returns: Json };
      // LEAD-05: owners/admins recompute one batch now (true = nothing left); members ask whether a recompute waits
      lead_scores_refresh: { Args: { p_org: string }; Returns: boolean };
      lead_scores_pending: { Args: { p_org: string }; Returns: boolean | null };
      // LEAD-05: adds the suggested rules while the business has none; how many were added
      lead_score_rules_suggest: { Args: { p_org: string }; Returns: number };
      // LEAD-05 (security invoker): { score, matched: [{ id, points }] }, or null when the lead cannot be read
      lead_score_breakdown: { Args: { p_org: string; p_lead: string }; Returns: Json };
      incomplete_records: { Args: { p_org: string; p_type: string; p_owner: string; p_limit?: number }; Returns: Json };
      // DQL-03: cleanup suggestions (invoker; RLS decides what is counted)
      cleanup_suggestions: { Args: { p_org: string; p_limit?: number }; Returns: Json };
      // computed field 0..100 on leads, contacts, companies and deals: used as `order=completeness`, not called as an RPC
      completeness: { Args: Record<string, never>; Returns: number | null };
      // computed field on leads, contacts, companies, deals, tasks and products (FXC-11): the normalized text the lists
      // search, used as a filter (`search_text=like.*…*`), not called as an RPC
      search_text: { Args: Record<string, never>; Returns: string };
      // MSG-07: computed field on conversation_states (a live record, and a lead that is not converted), used as a filter
      // (`conversation_listed=eq.true`), not called as an RPC
      conversation_listed: { Args: Record<string, never>; Returns: boolean };
      report_goal_forecast: { Args: { p_org: string; p_pipeline?: string | null; p_owner?: string | null }; Returns: Json };
      // GOL-05
      forecast_leaderboard: { Args: { p_org: string; p_period?: string }; Returns: Json };
      // MNY-05: open deals that need a decision, stuck or past their close date (migration pipeline_cleanup)
      report_pipeline_cleanup: { Args: { p_org: string; p_owner?: string | null }; Returns: Json };
      // MNY-01: money waiting: deals to close (the cleanup's) and unhandled leads as an estimate (migration money_waiting)
      report_money_waiting: { Args: { p_org: string; p_owner?: string | null }; Returns: Json };
      // BAL-03: debt aging for the business (invoker; {"allowed": false} without BAL-01's rights, partial when a row is hidden)
      report_debt_aging: { Args: { p_org: string; p_owner?: string | null }; Returns: Json };
      // COL-06: collected by month, method and rep, and the average collection days (invoker; COL-01's rights and partial rule)
      report_collection: { Args: { p_org: string; p_from: string; p_to: string; p_owner?: string | null }; Returns: Json };
      // PKG-07: active punch cards, utilisation, expiring cards and the money for entries not used yet (invoker; partial when a card is hidden)
      report_punch_cards: { Args: { p_org: string; p_days?: number }; Returns: Json };
      // MNY-06: what the system did this month, counts only (invoker; owners and admins, {"allowed": false} otherwise)
      report_monthly_summary: { Args: { p_org: string; p_month?: string | null }; Returns: Json };
      // DOC-05 / DOC-07: the invoice provider connection and issuing through it (migrations invoice_provider_settings, invoice_issue)
      invoice_provider_connect: { Args: { p_org: string; p_provider: string }; Returns: undefined };
      invoice_provider_disconnect: { Args: { p_org: string }; Returns: undefined };
      // DOC-06 (migrations invoice_provider_morning, invoice_issue_payments)
      invoice_provider_secret_set: { Args: { p_org: string; p_provider: string; p_ciphertext: string; p_key_version: number; p_account_ref: string; p_environment: string }; Returns: string };
      invoice_provider_connect_try: { Args: { p_org: string }; Returns: undefined };
      invoice_provider_offered: { Args: { p_provider: string }; Returns: boolean };
      invoice_provider_test_claim: { Args: { p_org: string; p_user: string }; Returns: Json };
      invoice_provider_test_finish: { Args: { p_org: string; p_lease: string; p_result: string }; Returns: string };
      accounting_document_rounding_clear: { Args: { p_org: string; p_document: string }; Returns: undefined };
      invoice_provider_check_recorded: { Args: { p_org: string; p_ok: boolean }; Returns: undefined };
      invoice_issue_customer: { Args: { p_org: string; p_kind: string; p_id: string }; Returns: Json };
      invoice_issue_begin: { Args: { p_org: string; p_key: string; p_kind: string; p_id: string; p_doc: Json }; Returns: Json };
      invoice_issue_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      invoice_issue_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      invoice_issue_state: { Args: { p_org: string; p_request: string }; Returns: Json };
      // DOC-11 / DOC-12: the documents.pull / documents.import worker's claim and record (service_role, the job's live lease),
      // the history import, the sync card and the "to assign" list (migration invoice_document_pulls)
      invoice_documents_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      invoice_documents_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      invoice_documents_import_start: { Args: { p_org: string; p_months?: number }; Returns: string };
      invoice_documents_sync_status: { Args: { p_org: string }; Returns: Json };
      invoice_document_assign: { Args: { p_org: string; p_item: string; p_contact?: string; p_company?: string }; Returns: string };
      invoice_document_dismiss: { Args: { p_org: string; p_item: string; p_reason: string }; Returns: undefined };
      accounting_document_imported_clear: { Args: { p_org: string; p_document: string }; Returns: undefined };
      // LNK-02 (owner (394) א): the payment_link.create worker's claim and record (service_role, the job's live lease)
      payment_link_page_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      payment_link_page_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      // LNK-04: the payment provider's signed webhook (service_role only, after the route checked the signature)
      payment_link_webhook: { Args: { p_provider: string; p_event: Json }; Returns: Json };
      // BIL-02..BIL-07 (owner (419) א): Mexuz's own billing of the business (definer; owners act, owners and admins read)
      billing_summary: { Args: { p_org: string }; Returns: Json };
      billing_quote: { Args: { p_org: string; p_plan: string; p_cycle: string; p_seats: number }; Returns: Json };
      // SMS-04 / BIL-13 (owner (510) א): the owner buys an SMS pack through the billing layer
      billing_sms_pack_quote: { Args: { p_org: string; p_pack: number }; Returns: Json };
      billing_sms_pack_begin: { Args: { p_org: string; p_key: string; p_pack: number; p_shown_total: number }; Returns: Json };
      billing_change_begin: {
        Args: { p_org: string; p_key: string; p_plan: string; p_cycle: string; p_seats: number; p_shown_total: number };
        Returns: Json;
      };
      billing_scheduled_cancel: { Args: { p_org: string }; Returns: Json };
      // BIL-10 (owner (494) ב): the owner cancels at the end of the paid period, or withdraws before it
      billing_cancel_schedule: { Args: { p_org: string }; Returns: Json };
      billing_cancel_withdraw: { Args: { p_org: string }; Returns: Json };
      billing_method_begin: { Args: { p_org: string; p_key: string; p_provider: string }; Returns: Json };
      billing_method_record: { Args: { p_org: string; p_request: string; p_result: Json }; Returns: Json };
      // the OPS-04 worker and the provider's webhook (service_role only)
      billing_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      billing_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      billing_webhook: { Args: { p_provider: string; p_event: Json }; Returns: Json };
      platform_billing: { Args: { p_org: string }; Returns: Json };
      platform_billing_unrecorded: { Args: Record<string, never>; Returns: Json };
      platform_billing_resume: { Args: { p_org: string }; Returns: Json };
      platform_billing_close: { Args: { p_request: string; p_outcome: string; p_note: string }; Returns: Json };
      // ADM-02: the platform billing screen (finance and the platform owner; aal2; logged)
      platform_billing_requests: { Args: { p_status?: string | null; p_purpose?: string | null; p_org?: string | null; p_limit?: number }; Returns: Json };
      platform_billing_invoices: { Args: { p_status?: string | null; p_org?: string | null; p_limit?: number }; Returns: Json };
      platform_billing_businesses: { Args: { p_state?: string | null; p_limit?: number }; Returns: Json };
      // LNK-07: a refund of a link's payment through the provider (owners/admins ask; the worker claims and records)
      payment_link_refund_begin: { Args: { p_org: string; p_key: string; p_payment: string; p_amount: number; p_note?: string | null }; Returns: Json };
      payment_link_refund_state: { Args: { p_org: string; p_payment: string }; Returns: Json };
      payment_link_refund_close: { Args: { p_org: string; p_request: string; p_outcome: string }; Returns: Json };
      payment_link_refund_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      payment_link_refund_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      invoice_issue_requests_open: { Args: { p_org: string }; Returns: Json };
      invoice_issue_close: { Args: { p_org: string; p_request: string }; Returns: Json };
      // DOC-14 (migration invoice_credit): a credit invoice through the provider, and what is left to credit
      invoice_credit_begin: { Args: { p_org: string; p_key: string; p_document: string; p_credit: Json }; Returns: Json };
      invoice_credit_room: { Args: { p_org: string; p_document: string }; Returns: Json };
      invoice_credit_release: { Args: { p_org: string; p_request: string }; Returns: Json };
      // COL-01: the collection screen's open debt documents (invoker; BAL-01's rights, BAL-03's partial rule)
      collection_documents: {
        Args: {
          p_org: string;
          p_owner?: string | null;
          p_overdue?: boolean;
          p_bucket?: string | null;
          p_customer_kind?: string | null;
          p_customer_id?: string | null;
        };
        Returns: Json;
      };
      // COL-03 answer (6): how many documents each customer promise the caller reads covers (counts only)
      payment_promise_coverage: { Args: { p_org: string; p_promises: string[] }; Returns: Json };
      // SUB-03, SUB-05
      recurring_billing_from_deal: { Args: { p_org: string; p_deal: string }; Returns: Json };
      recurring_billing_resume: { Args: { p_org: string; p_billing: string; p_make_up: boolean }; Returns: boolean };
      // SUB-06..08 (migration recurring_auto_charge_worker): the people's calls, and the worker's and webhook's (service_role)
      recurring_charge_setup_begin: { Args: { p_org: string; p_billing: string; p_key: string; p_provider: string }; Returns: Json };
      recurring_charge_set_enabled: { Args: { p_org: string; p_billing: string; p_enabled: boolean }; Returns: Json };
      recurring_charge_close: { Args: { p_org: string; p_charge: string; p_outcome: string }; Returns: Json };
      recurring_charge_stop: { Args: { p_org: string; p_cycle: string }; Returns: Json };
      recurring_charge_page_link: { Args: { p_org: string; p_billing: string }; Returns: string | null };
      recurring_charge_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      recurring_charge_record: { Args: { p_job: string; p_lease: string; p_result: Json }; Returns: Json };
      recurring_charge_webhook: { Args: { p_provider: string; p_event: Json }; Returns: Json };
      report_recurring_billing: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // GOL-03: progress against the goals the caller reads (migration goal_progress)
      report_goal_progress: {
        Args: { p_org: string; p_period?: string | null; p_period_start?: string | null; p_user?: string | null };
        Returns: Json;
      };
      // account security (migration 0014)
      mfa_required_orgs: { Args: Record<string, never>; Returns: Json };
      // businesses closed to the caller until payment (0161): [{ id, name, status, role }]
      closed_orgs: { Args: Record<string, never>; Returns: Json };
      // USR-15: the caller's businesses closed to them by the sign-in hours right now
      sign_in_hours_blocked_orgs: { Args: Record<string, never>; Returns: Json };
      // a member who is not the owner leaves a business closed until payment (0164)
      leave_closed_organization: { Args: { p_org: string }; Returns: undefined };
      // { enrolled: boolean, aal: string }
      mfa_status: { Args: Record<string, never>; Returns: Json };
      // backup codes (migration 0015): create needs aal2 and returns string[] once;
      // recover returns { ok, reason?: "wrong" | "too_many" | "no_factor" }
      mfa_recovery_codes_create: { Args: Record<string, never>; Returns: Json };
      mfa_recovery_codes_status: { Args: Record<string, never>; Returns: Json };
      mfa_recovery_codes_clear: { Args: Record<string, never>; Returns: undefined };
      mfa_recover: { Args: { p_code: string }; Returns: Json };
      // reset of two-step verification (migration 0016)
      org_members_mfa: { Args: { p_org: string }; Returns: Json };
      org_reset_member_mfa: { Args: { p_org: string; p_user: string }; Returns: undefined };
      // CAP-09: an owner or admin sets a member's working hours (null = the business's)
      set_member_working_hours: { Args: { p_org: string; p_user: string; p_hours: Json | null }; Returns: undefined };
      platform_find_user: { Args: { p_email: string }; Returns: Json };
      platform_reset_mfa: { Args: { p_user: string; p_reason: string; p_check: string }; Returns: undefined };
      // signed agreement (migration 0016)
      sign_agreement: { Args: { p_version: string; p_documents: Json; p_full_name: string; p_method: string; p_signature: string | null }; Returns: string };
      agreement_status: { Args: Record<string, never>; Returns: string | null };
      // USR-11: without p_quiet_set the stored quiet hours are kept
      set_notification_settings: {
        Args: { p_muted: string[]; p_no_push: string[]; p_quiet_set?: boolean; p_quiet_from?: string | null; p_quiet_until?: string | null };
        Returns: undefined;
      };
      // computed fields for sorting lists (migration 0032): used as `order=sort_owner`, not called as RPCs
      sort_status: { Args: Record<string, never>; Returns: number | null };
      sort_source: { Args: Record<string, never>; Returns: string | null };
      // LEAD-04: computed field on leads, the requested product's name (order=sort_requested_product)
      sort_requested_product: { Args: Record<string, never>; Returns: string | null };
      sort_owner: { Args: Record<string, never>; Returns: string | null };
      sort_company: { Args: Record<string, never>; Returns: string | null };
      // deals and tasks lists (migration 0035)
      sort_stage: { Args: Record<string, never>; Returns: number | null };
      sort_contact: { Args: Record<string, never>; Returns: string | null };
      // contacts and companies by type (CON-02)
      sort_type: { Args: Record<string, never>; Returns: number | null };
      // products by category name (PRD-01)
      sort_category: { Args: Record<string, never>; Returns: string | null };
      sort_unit: { Args: Record<string, never>; Returns: string | null };
      // quotes, accounting documents and payments by customer name (LST-09); sort_owner covers quotes too
      sort_customer: { Args: Record<string, never>; Returns: string | null };
      // accounting documents and payments by who recorded them (LST-09)
      sort_recorder: { Args: Record<string, never>; Returns: string | null };
      // PAY-02: each document's paid amount, balance and state and each payment's allocated amount and credit (invoker)
      money_allocation_state: { Args: { p_org: string; p_documents: string[]; p_payments: string[] }; Returns: Json };
      // ORD-02 / ORD-04: per order the billed, paid and requested amounts, the two states and each schedule step's coverage (invoker)
      order_money_state: { Args: { p_org: string; p_orders: string[] }; Returns: Json };
      // ORD-02: the orders list's filter, the numbered orders the caller reads in these states (setof orders, invoker)
      orders_by_money_state: { Args: { p_org: string; p_billing: string | null; p_payment: string | null }; Returns: OrderRow[] };
      // DOC-02: a document and its lines in one call
      accounting_document_record: { Args: { p_org: string; p_document: Json; p_lines: Json | null }; Returns: string };
      // DOC-03: the documents list by payment state and customer
      documents_by_pay_state: {
        Args: { p_org: string; p_states: string[] | null; p_contact: string | null; p_company: string | null };
        Returns: AccountingDocumentRow[];
      };
      documents_pay_summary: {
        Args: {
          p_org: string;
          p_states: string[] | null;
          p_contact: string | null;
          p_company: string | null;
          p_type: string | null;
          p_status: string | null;
          p_from: string | null;
          p_to: string | null;
          p_ids: string[] | null;
        };
        Returns: Json;
      };
      documents_pay_rows: { Args: { p_org: string; p_ids: string[] }; Returns: Json };
      // PAY-02: what the allocation window offers for a payment or a document (invoker)
      money_allocation_candidates: { Args: { p_org: string; p_payment: string | null; p_document: string | null }; Returns: Json };
      // PAY-03: the credit a document recorded on this deal / contact / company could use (invoker)
      money_customer_credit: { Args: { p_org: string; p_deal: string | null; p_contact: string | null; p_company: string | null }; Returns: Json };
      // PAY-03: allocates the same customer's credit to a document, oldest payment first (invoker)
      money_apply_credit: { Args: { p_org: string; p_document: string; p_max?: number | null }; Returns: Json };
      // DSC-03: a coupon on a draft quote or order (definer), and the uses of the business's coupons
      coupon_apply: { Args: { p_org: string; p_kind: string; p_document: string; p_code: string }; Returns: Json };
      coupon_remove: { Args: { p_org: string; p_kind: string; p_document: string }; Returns: Json };
      coupon_use_counts: { Args: { p_org: string }; Returns: Json };
      // PL-05: a bulk price update by percent (invoker): the preview and the update
      price_bulk_preview: {
        Args: { p_org: string; p_target: string; p_target_id: string; p_percent_bp: number; p_rounding: string };
        Returns: Json;
      };
      price_bulk_apply: {
        Args: { p_org: string; p_target: string; p_target_id: string; p_percent_bp: number; p_rounding: string; p_fingerprint: string };
        Returns: Json;
      };
      // GAP-12: records or replaces a contact's or company's opening balance (owners and admins); answers the new id
      opening_balance_set: {
        Args: {
          p_org: string;
          p_contact: string | null;
          p_company: string | null;
          p_amount: number;
          p_date: string;
          p_due?: string | null;
          p_job?: string | null;
        };
        Returns: string;
      };
      // PAY-03: a payment's credit (computed field, one rule)
      payment_credit: { Args: Record<string, never>; Returns: number };
      // PAY-08: computed fields on payments: the sum of the active refunds, and the amount that counts (0 unless recorded or confirmed)
      payment_refunded: { Args: Record<string, never>; Returns: number };
      payment_counted: { Args: Record<string, never>; Returns: number };
      // PAY-03: computed fields on contacts and companies for the "יתרת זכות" column and filter (owners and admins; null / false for others)
      credit_balance: { Args: Record<string, never>; Returns: number | null };
      has_credit: { Args: Record<string, never>; Returns: boolean };
      // BAL-02: computed fields on contacts and companies for the debt columns and filters (owners and admins; null / false for others)
      debt_balance: { Args: Record<string, never>; Returns: number | null };
      overdue_debt: { Args: Record<string, never>; Returns: number | null };
      has_debt: { Args: Record<string, never>; Returns: boolean };
      has_overdue_debt: { Args: Record<string, never>; Returns: boolean };
      // CON-11: computed fields on contacts and companies (null = not a customer, or the caller's view of its won deals is partial)
      customer_status: { Args: Record<string, never>; Returns: "active" | "dormant" | "former" | null };
      customer_value: { Args: Record<string, never>; Returns: number | null };
      // RET-01: the last purchase day (a won deal's close day or a counted payment's day); null as above
      customer_last_purchase: { Args: Record<string, never>; Returns: string | null };
      // CON-11: a contact's or company's status, purchases and value (invoker; BAL-01's partial rule)
      customer_summary: { Args: { p_org: string; p_contact: string | null; p_company: string | null }; Returns: Json };
      // RET-01: dormant contacts or companies from the kept facts (owners and admins; {allowed: false} otherwise)
      dormant_customers: { Args: { p_org: string; p_kind: string; p_limit?: number }; Returns: Json };
      // RET-04 (invoker): the contact's live referral link and how many records came through it
      referral_link_summary: { Args: { p_org: string; p_contact: string }; Returns: Json };
      // RET-04 (definer, members): the active web forms a link may point at
      referral_forms: { Args: { p_org: string }; Returns: Array<{ id: string; name: string; token: string }> };
      // RET-03 (invoker): the card's latest score, the report, and the customers due for a survey
      nps_contact_summary: { Args: { p_org: string; p_contact: string }; Returns: Json };
      nps_report: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // RET-03 follow-up (owner (923) א, (977) א): a person sends the survey to the contact (marketing, a secret-link page)
      nps_survey_send: { Args: { p_org: string; p_contact: string; p_channel?: string | null }; Returns: Json };
      nps_due_contacts: {
        Args: { p_org: string; p_limit?: number };
        Returns: Array<{ contact_id: string; full_name: string | null; last_score: number | null; last_responded_on: string | null }>;
      };
      // RET-01 (64) ג: the question's number, and the opt-in run over customers already dormant (managers of automations)
      dormant_customer_count: { Args: { p_org: string; p_kind: string }; Returns: number };
      run_dormant_backfill: { Args: { p_org: string; p_automation: string }; Returns: Json };
      // a page's organization context in one call (migration 0028)
      org_context: { Args: { p_org: string }; Returns: Json };
      // plan, limits and usage of a business, members only (migration 0046, FXU-04)
      org_plan_usage: { Args: { p_org: string }; Returns: Json };
      // QUO-03: an owner or admin moves the next number of a series forward; returns the new next number
      number_sequence_jump: { Args: { p_org: string; p_kind: string; p_next: number }; Returns: number };
      my_agreement: { Args: Record<string, never>; Returns: Json };
      // global search (migration 0017), security invoker: { leads, contacts, companies, deals, notes }
      search_records: { Args: { p_org: string; p_query: string; p_limit?: number }; Returns: Json };
      // deals board (migration 0022), security invoker: [{ stage_id, count, amount_agorot }]
      deal_stage_totals: { Args: { p_org: string; p_pipeline: string }; Returns: Json };
      // contact / company card summary (REC-10), security invoker:
      // { deals: [{ status, currency, count, sum }], last_touch, next_task, open_tasks }
      record_summary: { Args: { p_org: string; p_type: string; p_id: string }; Returns: Json };
      // invitation page (migration 0023): null when the token matches nothing
      invitation_preview: { Args: { p_token: string }; Returns: Json };
      // handover (migration 0024): { leads, contacts, companies, deals, tasks } moved
      set_primary_team: { Args: { p_org: string; p_team: string; p_user: string; p_primary: boolean }; Returns: undefined };
      transfer_records: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // sample data (USR-04), owners and admins: { created }; refused while it is there (hint sample:exists)
      sample_data_add: { Args: { p_org: string }; Returns: Json };
      // the records that are sample data, live or in the recycle bin (ids only); removable = still untouched
      // removes the untouched sample records in one transaction (separate, hand-pasted migration): { removed, kept }
      sample_data_remove: { Args: { p_org: string }; Returns: Json };
      sample_data_records: { Args: { p_org: string }; Returns: Array<{ record_type: string; record_id: string; removable: boolean }> };
      // busy times of people in a meeting (CAL-05): id and title only of meetings the caller may read;
      // busy_from / busy_to add the meeting type's buffers (CAL-08)
      // CAL-09: a weekly series made in one transaction (security invoker); { series_id, ids }
      // CAL-09: of the given meetings, the ids the caller could delete now (mirrors meetings_delete)
      meetings_removable: { Args: { p_org: string; p_ids: string[] }; Returns: string[] };
      // AI-05 (021641): may the caller edit this lead, contact, company or deal now (the update policies' rule, invoker)
      record_edit_allowed: { Args: { p_org: string; p_kind: string; p_id: string }; Returns: boolean };
      // CAL-13: a held meeting's draft order (the button) and what each meeting's card shows
      meeting_order_draft_create: { Args: { p_org: string; p_meeting: string }; Returns: Json };
      meeting_order_draft_states: { Args: { p_org: string; p_meetings: string[] }; Returns: Json };
      create_meeting_series: {
        Args: { p_org: string; p_meeting: Json; p_times: Json; p_participants?: string[] };
        Returns: Json;
      };
      // CAL-17: the form's picker (free or taken, never which meeting holds a resource)
      calendar_resources_for_meeting: {
        Args: { p_org: string; p_starts: string; p_ends: string; p_before?: number; p_after?: number; p_exclude?: string | null };
        Returns: Json;
      };
      meeting_busy: {
        Args: { p_org: string; p_users: string[]; p_from: string; p_to: string; p_exclude?: string | null };
        Returns: Array<{
          user_id: string;
          meeting_id: string | null;
          title: string | null;
          starts_at: string;
          ends_at: string;
          busy_from: string;
          busy_to: string;
        }>;
      };
      // GAP-07 (owner (825) א): external ICS calendars; claim and record are service_role only
      external_calendar_add: { Args: { p_org: string; p_id: string; p_label: string; p_host: string; p_envelope: string }; Returns: string };
      external_calendar_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      external_calendar_record: {
        Args: { p_job: string; p_lease: string; p_outcome: string; p_events?: Json; p_code?: string; p_truncated?: boolean };
        Returns: Json;
      };
      external_calendar_busy: {
        Args: { p_org: string; p_users: string[]; p_from: string; p_to: string };
        Returns: Array<{ user_id: string; starts_at: string; ends_at: string; all_day: boolean | null; summary: string | null }>;
      };
      // CAL-07: the personal calendar link (migration 0102); calendar_feed_events is service_role only
      calendar_feed_status: { Args: { p_org: string }; Returns: Json };
      // CMP-01 / CMP-03: campaigns
      campaign_set_recipients: {
        Args: { p_org: string; p_campaign: string; p_ids: string[]; p_first: boolean; p_last: boolean };
        Returns: Json;
      };
      campaign_estimate: { Args: { p_org: string; p_campaign: string }; Returns: Json };
      campaign_approve: { Args: { p_org: string; p_campaign: string; p_seen_eligible: number }; Returns: Json };
      campaign_ab_pick: { Args: { p_org: string; p_campaign: string; p_winner: string }; Returns: Json };
      campaign_ab_status: { Args: { p_org: string; p_campaign: string }; Returns: Json };
      campaign_cancel: { Args: { p_org: string; p_campaign: string }; Returns: Json };
      // CMP-03: the campaign report (invoker, counts only)
      campaign_report: { Args: { p_org: string; p_campaign: string }; Returns: Json };
      // CMP-04: sequences (owners and admins)
      sequence_set_status: { Args: { p_org: string; p_sequence: string; p_status: string }; Returns: Json };
      sequence_enroll: { Args: { p_org: string; p_sequence: string; p_ids: string[]; p_segment?: string | null }; Returns: Json };
      sequence_unenroll: { Args: { p_org: string; p_enrollment: string }; Returns: Json };
      calendar_feed_create: { Args: { p_org: string }; Returns: string };
      calendar_feed_revoke: { Args: { p_org: string }; Returns: undefined };
      calendar_feed_events: { Args: { p_token: string }; Returns: Json };
      // CAL-10: the public booking page; both service_role only
      booking_page_public: { Args: { p_token: string; p_from?: string | null; p_ip_hash?: string | null }; Returns: Json };
      booking_submit: {
        Args: {
          p_token: string;
          p_starts_at: string;
          p_payload: Json;
          p_ip_hash?: string | null;
          p_user_agent?: string | null;
          p_is_spam?: boolean;
        };
        Returns: Json;
      };
      // BIZ-02: the public business card and its "leave details" form; service_role only
      // BIZ-03: the scan (service_role only): {path, campaign} or P0002; the counts per code (owners/admins)
      qr_scan: { Args: { p_token: string }; Returns: Json };
      // OPS-02 (owner (40) ב, (42) ד): the secret-link pages' shared per-sender limit of "not found" answers (service_role only)
      public_sender_check: { Args: { p_sender: string }; Returns: boolean };
      public_sender_miss: { Args: { p_sender: string }; Returns: number | null };
      // CAP-12: whether a public form is flooded, so its page shows Turnstile and its route asks for a token (service_role only)
      public_form_captcha_needed: { Args: { p_kind: string; p_token: string; p_ip_hash?: string | null }; Returns: boolean };
      // INT-02: the server stores a connection's encrypted secret (owners/admins)
      integration_secret_set: { Args: { p_org: string; p_integration: string; p_ciphertext: string; p_key_version: number }; Returns: string };
      // CAP-11: the Meta webhook's functions (service_role only) and the settings screen's counts (owners/admins)
      meta_lead_receive: { Args: { p_page_id: string; p_leads: Json }; Returns: Json };
      meta_lead_claim: { Args: { p_limit?: number; p_ids?: string[] | null }; Returns: Json };
      meta_lead_finish: { Args: { p_arrival: string; p_lease: string; p_lead?: Json | null; p_error?: string | null }; Returns: string };
      integration_test_claim: { Args: { p_org: string; p_integration: string; p_user: string }; Returns: Json };
      integration_test_finish: { Args: { p_org: string; p_integration: string; p_lease: string; p_result: string }; Returns: string };
      meta_lead_summary: { Args: { p_org: string }; Returns: Json };
      // CAP-13 (owner (818) א): Google Ads and TikTok leads (service_role only, but the summary)
      google_lead_sender: { Args: { p_integration: string; p_ip_hash: string | null; p_miss?: boolean }; Returns: boolean };
      google_lead_key: { Args: { p_hook: string }; Returns: Json };
      google_lead_submit: { Args: { p_hook: string; p_integration: string; p_lead: Json }; Returns: string };
      tiktok_lead_receive: { Args: { p_advertiser: string; p_leads: Json }; Returns: Json };
      tiktok_lead_claim: { Args: { p_limit?: number; p_ids?: string[] | null }; Returns: Json };
      tiktok_lead_finish: { Args: { p_arrival: string; p_lease: string; p_lead?: Json | null; p_error?: string | null }; Returns: string };
      ad_lead_summary: { Args: { p_org: string }; Returns: Json };
      ad_lead_routing_set: { Args: { p_org: string; p_integration: string; p_assign_mode: string; p_owner: string | null; p_team: string | null }; Returns: undefined };
      tiktok_test_claim: { Args: { p_org: string; p_integration: string; p_user: string }; Returns: Json };
      tiktok_test_finish: { Args: { p_org: string; p_integration: string; p_lease: string; p_result: string }; Returns: string };
      // WA-03: the WhatsApp Cloud webhook (service_role only)
      whatsapp_inbound: { Args: { p_phone_number_id: string; p_messages: Json; p_statuses: Json }; Returns: Json };
      whatsapp_inbound_rate_take: { Args: { p_phone_number_id: string; p_n: number }; Returns: Json };
      email_inbound: { Args: { p_provider: string; p_local_part: string; p_email: Json; p_sender_aligned: boolean }; Returns: Json };
      email_inbound_rate_take: { Args: { p_local_part: string }; Returns: Json };
      // owner (784) א: the inbound email webhook records one uploaded attachment (service_role)
      email_attachment_record: { Args: { p_attachment: string; p_outcome: string; p_code?: string | null }; Returns: Json };
      email_reply_token_issue: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // owner (783) א: the OPS-04 worker's composer for email.forward (service_role, the live lease)
      email_forward_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      email_intake_address: { Args: { p_org: string }; Returns: Json };
      email_intake_address_set: { Args: { p_org: string; p_action: "on" | "off" | "renew" }; Returns: Json };
      email_bcc_address: { Args: { p_org: string; p_renew?: boolean }; Returns: Json };
      // EML-07: the shared inboxes (owners/admins)
      shared_inboxes_list: { Args: { p_org: string }; Returns: Json };
      shared_inbox_save: {
        Args: { p_org: string; p_id: string | null; p_label: string; p_assign_mode: "none" | "round_robin"; p_team: string | null };
        Returns: Json;
      };
      shared_inbox_set: { Args: { p_org: string; p_id: string; p_action: "on" | "off" | "renew" }; Returns: Json };
      // TKT-02: an inbox opens support tickets (owners/admins; the tickets key to switch on)
      shared_inbox_tickets_set: { Args: { p_org: string; p_id: string; p_on: boolean }; Returns: Json };
      // WA-04 / WA-03 outbound: a template's submission (owners/admins), a person's send, and the worker's composer (service_role)
      whatsapp_template_submit: { Args: { p_org: string; p_template: string }; Returns: Json };
      whatsapp_send: {
        Args: { p_org: string; p_kind: string; p_record: string; p_text: string | null; p_template: string | null; p_variables: string[] | null };
        Returns: Json;
      };
      whatsapp_job_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // WA-05 (owner (769) א): the worker's two calls for an inbound media item (service_role, the live lease)
      whatsapp_media_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      whatsapp_media_record: {
        Args: { p_job: string; p_lease: string; p_outcome: string; p_size?: number; p_mime?: string; p_code?: string };
        Returns: Json;
      };
      // ADS-02 .. ADS-04 (owner (781) א): the worker's calls (service_role, the live lease), the settings screen's counts and
      // the report
      ad_event_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      ad_event_record: { Args: { p_job: string; p_lease: string; p_outcome: string; p_code?: string }; Returns: Json };
      ad_spend_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      ad_spend_record: { Args: { p_job: string; p_lease: string; p_outcome: string; p_rows?: Json; p_code?: string }; Returns: Json };
      ad_platform_summary: { Args: { p_org: string }; Returns: Json };
      ad_account_connect_try: { Args: { p_org: string }; Returns: undefined };
      ad_accounts_taken: { Args: { p_org: string }; Returns: string[] };
      report_ad_performance: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      // ADS-06 (owner (790) א): a shared snapshot of the report behind a secret link (owners and admins; the page: service_role)
      ad_report_link_create: { Args: { p_org: string; p_from: string; p_to: string; p_days?: number }; Returns: Json };
      ad_report_link_revoke: { Args: { p_org: string; p_link: string }; Returns: boolean };
      ad_report_links_list: { Args: { p_org: string }; Returns: Json };
      ad_report_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // CHN-04: partner referrals (platform staff; the add and update: the platform owner)
      platform_partners: { Args: Record<string, never>; Returns: Json };
      platform_partner_orgs: { Args: { p_partner: string }; Returns: Json };
      platform_partner_add: { Args: { p_label: string; p_trial_extra_days?: number; p_user_email?: string | null }; Returns: Json };
      platform_partner_update: { Args: { p_partner: string; p_label: string; p_trial_extra_days: number; p_active: boolean }; Returns: boolean };
      platform_partner_set_user: { Args: { p_partner: string; p_user_email?: string | null }; Returns: boolean };
      partner_home: { Args: Record<string, never>; Returns: Json };
      is_partner: { Args: Record<string, never>; Returns: boolean };
      // CHN-02: the monthly report to a client (owners and admins; the page: service_role)
      agency_report_create: { Args: { p_org: string; p_month: string }; Returns: string };
      agency_report_approve: { Args: { p_org: string; p_report: string; p_days?: number }; Returns: Json };
      agency_report_discard: { Args: { p_org: string; p_report: string }; Returns: boolean };
      agency_report_revoke: { Args: { p_org: string; p_report: string }; Returns: boolean };
      agency_reports_list: { Args: { p_org: string }; Returns: Json };
      agency_report_preview: { Args: { p_org: string; p_report: string }; Returns: Json };
      agency_report_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      whatsapp_send_ready: { Args: { p_org: string }; Returns: Json };
      // SPD-07: the site widget's display settings and its short form (service_role only)
      site_widget_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      site_widget_submit: {
        Args: { p_token: string; p_payload: Json; p_ip_hash?: string | null; p_user_agent?: string | null; p_is_spam?: boolean };
        Returns: Json;
      };
      qr_code_scans: { Args: { p_org: string; p_days?: number }; Returns: Json };
      // BIZ-03 (owner, 27 October 2026, answer (ה)): a member learns whether the platform switched off the external QR links
      qr_external_blocked: { Args: { p_org: string }; Returns: boolean };
      // platform staff: the emergency switch for one business's external QR links (owner or support; logged)
      platform_qr_external_block: { Args: { p_org: string }; Returns: Json };
      platform_set_qr_external_block: { Args: { p_org: string; p_blocked: boolean; p_reason: string }; Returns: Json };
      // CNS-11 (migration consent_report_sending_hold): the consents report, the platform's alert and sending hold
      report_consents: { Args: { p_org: string; p_from: string; p_to: string }; Returns: Json };
      platform_consent_alerts: { Args: { p_days?: number }; Returns: Json };
      platform_set_sending_hold: { Args: { p_org: string; p_held: boolean; p_reason: string }; Returns: Json };
      platform_sending_hold: { Args: { p_org: string }; Returns: Json };
      sending_hold_for: { Args: { p_org: string }; Returns: Json };
      // SMS-01b: the platform's approval of a business's letter SMS sender name
      platform_set_sms_sender_approval: { Args: { p_org: string; p_name: string; p_approved: boolean }; Returns: Json };
      // SMS-06 (migration sms_packs)
      platform_sms_grant: { Args: { p_org: string; p_pack: number; p_note: string | null }; Returns: Json };
      platform_sms_balance: { Args: { p_org: string }; Returns: Json };
      // RVW-124, owner (452) ב: a business's caps on new invoice issue requests (owner sets, aal2; every platform role reads)
      platform_set_invoice_issue_cap: { Args: { p_org: string; p_daily: number | null; p_hourly: number | null }; Returns: Json };
      platform_invoice_issue_cap: { Args: { p_org: string }; Returns: Json };
      platform_list_sms_sender_pending: { Args: Record<string, never>; Returns: Json };
      business_card_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // BIZ-01: the public business page (service_role only)
      business_page_link_create: { Args: { p_org: string }; Returns: string };
      // ADM-03: deleting the business (owner, aal2, typed name, Supabase Auth's emailed reauthentication code; 30 days read-only, then removed)
      org_deletion_request: { Args: { p_org: string; p_typed_name: string }; Returns: Json };
      org_deletion_confirm: { Args: { p_org: string; p_code: string }; Returns: Json };
      org_deletion_cancel: { Args: { p_org: string }; Returns: Json };
      org_deletion_status: { Args: { p_org: string }; Returns: Json };
      // BIZ-05: the personal prefill link (staff) and the customer's page (service_role only)
      prefill_link_create: { Args: { p_org: string; p_form: string; p_record_type: string; p_record_id: string }; Returns: string };
      prefill_link_revoke: { Args: { p_org: string; p_link: string }; Returns: boolean };
      prefill_links_for_record: { Args: { p_org: string; p_record_type: string; p_record_id: string }; Returns: Json };
      prefill_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      prefill_public_submit: { Args: { p_token: string; p_ip_hash?: string | null; p_values?: Json | null }; Returns: Json };
      // RET-03 follow-up (owner (923) א): the customer's NPS answer page (service_role only)
      nps_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      nps_public_submit: { Args: { p_token: string; p_ip_hash?: string | null; p_score?: number | null; p_comment?: string | null }; Returns: Json };
      // TKT-05: the ticket satisfaction survey's page (service_role only), its switch and the ticket's survey state
      ticket_survey_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      ticket_survey_public_submit: { Args: { p_token: string; p_ip_hash?: string | null; p_score?: number | null; p_comment?: string | null }; Returns: Json };
      ticket_survey_settings: { Args: { p_org: string }; Returns: Json };
      ticket_survey_set: { Args: { p_org: string; p_enabled: boolean }; Returns: Json };
      ticket_survey_status: { Args: { p_org: string; p_ticket: string }; Returns: Json };
      // USR-11 / WAB-03 (service_role only): the daily summary's composer (the worker) and its one-click stop link
      digest_job_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      scheduled_report_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // USR-09
      invitation_job_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      signup_job_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // BIL-09 (owner (511) א): the email to the owners when a charge fails
      billing_notice_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // USR-02 (owner (823) ב): the notification email's composer (service_role, the live lease only)
      notify_email_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      invitation_email_queue: { Args: { p_org: string; p_invitation: string }; Returns: Json };
      invitation_email_status: { Args: { p_org: string }; Returns: Json };
      // RPT-04 / RPT-06: security invoker, RLS decides
      custom_report_run: { Args: { p_org: string; p_spec: Json; p_filters?: Json }; Returns: Json };
      custom_report_export_log: { Args: { p_org: string; p_report: string; p_rows: number; p_format?: string }; Returns: undefined };
      custom_report_file_log: { Args: { p_org: string; p_report: string; p_rows: number; p_format?: string; p_records?: number | null }; Returns: undefined };
      custom_report_records: { Args: { p_org: string; p_spec: Json; p_filters?: Json }; Returns: Json };
      scheduled_report_create: {
        Args: { p_org: string; p_report: string; p_period: string | null; p_frequency: string; p_weekday: number | null; p_send_at: string; p_recipients: string[] };
        Returns: string;
      };
      digest_stop: { Args: { p_token: string; p_ip_hash?: string | null; p_stop?: boolean }; Returns: Json };
      business_page_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // CMP-06: the landing page and its lead form (service_role only)
      landing_page_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      landing_page_link_create: { Args: { p_org: string; p_page: string }; Returns: string };
      landing_pages_blocked: { Args: { p_org: string }; Returns: boolean };
      platform_landing_page_block: { Args: { p_org: string }; Returns: Json };
      platform_set_landing_page_block: { Args: { p_org: string; p_blocked: boolean; p_reason: string }; Returns: Json };
      landing_page_submit: {
        Args: { p_token: string; p_payload: Json; p_ip_hash?: string | null; p_user_agent?: string | null; p_is_spam?: boolean };
        Returns: Json;
      };
      business_page_submit: {
        Args: { p_token: string; p_payload: Json; p_ip_hash?: string | null; p_user_agent?: string | null; p_is_spam?: boolean };
        Returns: Json;
      };
      business_card_submit: {
        Args: { p_token: string; p_payload: Json; p_ip_hash?: string | null; p_user_agent?: string | null; p_is_spam?: boolean };
        Returns: Json;
      };
      // CAL-10b: the customer's personal link (cancel or change); all service_role only
      booking_manage_public: { Args: { p_token: string; p_from?: string | null; p_ip_hash?: string | null }; Returns: Json };
      booking_manage_cancel: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // CAL-12 (owner (177) ב): the customer confirms the meeting through the personal link
      booking_manage_confirm: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // CAL-12: the personal link a meeting message carries, for the holder of the job's lease (no caller yet)
      meeting_reminder_link: { Args: { p_job: string; p_lease: string }; Returns: Json };
      booking_manage_change: { Args: { p_token: string; p_starts_at: string; p_ip_hash?: string | null }; Returns: Json };
      // GAP-01: a test notification to the caller; { ok: true } | { ok: false, reason: "rate", retry_seconds }
      send_test_notification: { Args: { p_org: string }; Returns: Json };
      // SPD-01: "I took it": { ok: true, result: 'taken' | 'acknowledged' } | { ok: false, reason: 'taken', owner_name } | { ok: false, reason: 'closed' }
      take_lead: { Args: { p_org: string; p_lead: string }; Returns: Json };
      // SPD-01 (owner (212) ב): a lead nobody owns offered to the caller to take (null when not offered), its timeline, the waiting
      // list's offered rows and the menu's counter (up to 100)
      unowned_lead: { Args: { p_org: string; p_lead: string }; Returns: Json };
      unowned_lead_timeline: { Args: { p_org: string; p_lead: string }; Returns: Json };
      unowned_leads_waiting: {
        Args: { p_org: string; p_limit?: number };
        Returns: Array<{
          id: string;
          full_name: string | null;
          email: string | null;
          phone: string | null;
          phone_e164: string | null;
          company_name: string | null;
          source_id: string | null;
          team_id: string | null;
          created_at: string;
        }>;
      };
      unowned_leads_waiting_count: { Args: { p_org: string }; Returns: number };
      // TASK-07: the first team member to take a team task becomes its owner; {ok, owner_id} or {ok:false, reason: taken|closed|lead}
      take_task: { Args: { p_org: string; p_task: string }; Returns: Json };
      // FLD-05: adds an industry template's missing lists; { added: {...counts}, limits: ["limit:<key>"] }
      apply_industry_template: { Args: { p_org: string; p_industry: string }; Returns: Json };
      // REC-02: who a note on this record may mention (active members who may see it, not the caller)
      mention_candidates: { Args: { p_org: string; p_kind: string; p_id: string }; Returns: Array<{ user_id: string; name: string }> };
      // merging duplicates (migration 0020): picks = { column: "merge" }
      merge_records: { Args: { p_org: string; p_type: string; p_keep: string; p_merge: string; p_picks?: Json }; Returns: undefined };
      // MSG-05: this month's messages per channel, the caps and the waiting counts (owners/admins; else {allowed: false})
      message_usage: { Args: { p_org: string }; Returns: Json };
      // MSG-05 (135) ב: owners/admins cancel a channel's marketing messages waiting for the cap; answers how many
      message_cancel_waiting: { Args: { p_org: string; p_channel: string }; Returns: number };
      my_sessions: { Args: Record<string, never>; Returns: Json };
      // USR-13 connected devices (migration 021372)
      account_session_label: { Args: { p_label: string }; Returns: boolean };
      account_session_sign_out: { Args: { p_session: string }; Returns: Json };
      org_login_events: { Args: { p_org: string; p_limit?: number }; Returns: Json };
      // privacy erasure (migration 0027)
      audit_erase_candidates: { Args: { p_org: string; p_query: string }; Returns: Json };
      audit_erase_record: { Args: { p_org: string; p_type: string; p_id: string }; Returns: number };
      // -1 = paused until the server can complete it (CNS); p_person_request records "do not contact"
      audit_erase_request: { Args: { p_org: string; p_type: string; p_id: string; p_person_request: boolean }; Returns: number };
      // adds and removes tags on one record (migration 0042)
      change_record_tags: { Args: { p_table: string; p_org: string; p_id: string; p_add: string[]; p_remove: string[] }; Returns: boolean };
      // import duplicates of a chunk, with the caller's rights (migration 0044)
      import_find_duplicates: {
        Args: { p_org: string; p_entity: string; p_phones: string[]; p_emails: string[]; p_tax_ids: string[]; p_names: string[] };
        Returns: Array<{ id: string; phone_e164: string | null; email: string | null; tax_id: string | null; name: string | null }>;
      };
      // CNS-05: the import's consents through the register (caller's own running job; one word per item)
      import_record_consents: {
        Args: { p_org: string; p_job: string; p_items: Json };
        Returns: Array<"written" | "locked" | "other_address" | "refused" | "invalid">;
      };
      // GAP-12: an import's notes, one 'import_note' timeline entry each (definer; the caller's own running import)
      import_record_notes: {
        Args: { p_org: string; p_job: string; p_items: Json };
        Returns: Array<"written" | "exists" | "refused" | "invalid">;
      };
      // GAP-12: punch card balances of a contacts import (definer; the caller's own running job, an owner or admin)
      import_punch_cards: {
        Args: { p_org: string; p_job: string; p_items: Json };
        Returns: Array<"written" | "exists" | "refused" | "invalid" | "product" | "product_ambiguous" | "entries" | "date">;
      };
      // WAB-07: an exported WhatsApp chat as one import note on a lead, contact or deal the caller may edit; definer
      whatsapp_chat_import: {
        Args: { p_org: string; p_type: string; p_id: string; p_body: string; p_occurred_at: string; p_meta: Json };
        Returns: string;
      };
      // PRD-05: products whose SKU (without case) is one of these; security invoker
      product_sku_matches: { Args: { p_org: string; p_skus: string[] }; Returns: Array<{ id: string; sku: string }> };
      // IMP-03: live deals the caller reads whose name equals one of the given ones; security invoker
      deal_name_matches: { Args: { p_org: string; p_names: string[] }; Returns: Array<{ id: string; name: string }> };
      // CNS-06: the business's do-not-market list (owners and admins; definer). Addresses go in, never come out.
      consent_blocklist_add: {
        Args: { p_org: string; p_channel: string; p_addresses: string[]; p_reason: string };
        Returns: { added: number; existing: number; invalid: number[] };
      };
      // CNS-06 answer 4: the same with an optional note (up to 200 characters)
      consent_blocklist_add_noted: {
        Args: { p_org: string; p_channel: string; p_addresses: string[]; p_reason: string; p_note: string | null };
        Returns: { added: number; existing: number; invalid: number[] };
      };
      consent_blocklist_remove: { Args: { p_org: string; p_id: string; p_reason: string }; Returns: undefined };
      consent_blocklist_find: { Args: { p_org: string; p_address: string }; Returns: Json };
      consent_blocklist_summary: { Args: { p_org: string }; Returns: Json };
      // PRV-01: the lead retention policy (definer; owners and admins of the business; set and keep need a writable one)
      lead_retention_preview: { Args: { p_org: string; p_months: number }; Returns: Json };
      lead_retention_status: { Args: { p_org: string }; Returns: Json };
      lead_retention_round_leads: { Args: { p_org: string; p_offset?: number }; Returns: Json };
      lead_retention_set: { Args: { p_org: string; p_enabled: boolean; p_months: number | null; p_confirm: boolean }; Returns: Json };
      lead_retention_keep: { Args: { p_org: string; p_lead: string }; Returns: undefined };
      // CNS-06: is the record's own address blocked for marketing, per channel (definer; whoever reads the record).
      // 'listed' (owners and admins: on the business's blocklist) or 'blocked' (everyone else, and an opt-out or erasure
      // of the same address elsewhere in the business)
      // CNS-12: the ids among these leads or contacts whose primary phone is marked "אל תתקשר" (security invoker, 200 ids)
      do_not_call_records: {
        Args: { p_org: string; p_kind: string; p_ids: string[] };
        Returns: string[];
      };
      // CNS-12: the contact_channels ids of a contact's further phones that are marked (security invoker)
      do_not_call_channels: {
        Args: { p_org: string; p_contact: string };
        Returns: string[];
      };
      // CNS-12: mark a record's phone "אל תתקשר" (whoever may edit the record) / remove the mark (owners and admins)
      do_not_call_mark: {
        Args: { p_org: string; p_kind: string; p_id: string; p_reason?: string };
        Returns: { status: "marked" | "exists" };
      };
      do_not_call_unmark: {
        Args: { p_org: string; p_kind: string; p_id: string; p_reason: string };
        Returns: { removed: number; still_listed: boolean };
      };
      consent_record_blocks: {
        Args: { p_org: string; p_kind: string; p_id: string };
        Returns: Array<{ channel: string; block: "listed" | "blocked" }>;
      };
      // CNS-01: the latest entry per channel of a lead or contact (security invoker)
      consent_current: {
        Args: { p_org: string; p_kind: string; p_id: string };
        Returns: Array<{
          channel: string;
          state: string;
          source: string;
          method: string | null;
          wording: string | null;
          recorded_by: string | null;
          created_at: string;
          // null = cannot check (no hash key)
          current_address: boolean | null;
        }>;
      };
      // FLD-07 (migration field_settings): records holding a unique field's value another record holds
      // FLD (owner, 9 November 2026): what keeps each field of a record type from being deleted (owners/admins; counts only)
      custom_field_usage: { Args: { p_org: string; p_object: string }; Returns: Json };
      // FLD-12: {record id: {field key: value}} of the formula and roll-up fields, under the caller's RLS (at most 200 ids)
      computed_field_values: { Args: { p_org: string; p_type: string; p_ids: string[] }; Returns: Json };
      // FLD-12 (owner (542) ב, (543) ב): computed fields on leads, contacts, companies and deals, the stored {key: value} while
      // current (else null); lists order and filter by stored_formulas->key / stored_rollups->key, not called as an RPC
      stored_formulas: { Args: Record<string, never>; Returns: Json | null };
      stored_rollups: { Args: Record<string, never>; Returns: Json | null };
      // FLD-12 (543) ב: does the caller see every record of the business (owner, admin, visibility "everyone")
      computed_full_view: { Args: { p_org: string }; Returns: boolean };
      // FLD-12 (540) ב: the numbering runs of existing records, for owners and admins ([] for others)
      computed_numbering_status: { Args: { p_org: string }; Returns: Json };
      // FLD-12 (540) ב, (542) ב: the worker's two job functions (service_role, the live lease only)
      computed_refresh_run: { Args: { p_job: string; p_lease: string }; Returns: Json };
      computed_number_run: { Args: { p_job: string; p_lease: string }; Returns: Json };
      custom_unique_clashes: {
        Args: { p_org: string; p_type: string; p_ids: string[] };
        Returns: Array<{ record_id: string; field_key: string; field_label: string; other_id: string | null }>;
      };
      // CON-09: the one domain two or more of the company's readable live contacts share, else null
      company_contact_domain: { Args: { p_org: string; p_company: string }; Returns: string | null };
      // CON-09: live companies the caller reads with this email's domain, own or from contacts (max 6)
      company_domain_matches: {
        Args: { p_org: string; p_email: string };
        Returns: Array<{ id: string; name: string; domain: string; kind: "exact" | "parent" | "contacts" }>;
      };
      // CON-01: live contacts whose further phones (E.164) or emails match; security invoker
      contact_channel_matches: {
        Args: { p_org: string; p_phones: string[]; p_emails: string[] };
        Returns: Array<{ contact_id: string; kind: "phone" | "email"; value: string }>;
      };
      // an exported list goes to the audit log (migration 0034)
      // RPT-02 review: a read-only look at the month's PDF quota and the minute's rate (null = room left, else the hint)
      pdf_quota_check: { Args: { p_org: string }; Returns: string | null };
      log_export: { Args: { p_org: string; p_kind: string; p_report: string | null; p_rows: number; p_format?: "csv" | "xlsx" | "pdf" }; Returns: undefined };
      // PRM-01: owners and admins set a manager's or member's extra permissions (the whole set)
      // PRM-03: give a member a custom role of their base role, or take it away (null)
      // PRM-04: open a restricted pipeline to everyone again, once it has no rule
      pipeline_access_open: { Args: { p_org: string; p_pipeline: string }; Returns: undefined };
      set_member_custom_role: { Args: { p_org: string; p_user: string; p_role: string | null }; Returns: undefined };
      set_member_permissions: { Args: { p_org: string; p_user: string; p_permissions: string[] }; Returns: string[] };
      // PRM-01: the keys the caller holds (all for owners and admins)
      my_permissions: { Args: { p_org: string }; Returns: string[] };
      // QUO-02: the lines of a quote in a new order (security invoker); the number moved
      quote_lines_reorder: { Args: { p_org: string; p_quote: string; p_ids: string[] }; Returns: number };
      // FXD-07: one call per multi-step operation (migration 020220)
      set_default_pipeline: { Args: { p_org: string; p_pipeline: string }; Returns: undefined };
      set_default_lead_status: { Args: { p_org: string; p_status: string }; Returns: undefined };
      reorder_positions: { Args: { p_table: string; p_org: string; p_ids: string[] }; Returns: number };
      undo_import: { Args: { p_org: string; p_job: string }; Returns: Json };
      // QUO-04: a template made from a quote the caller reads (security invoker); the new template's id
      quote_template_save: { Args: { p_org: string; p_quote: string; p_name: string }; Returns: string };
      // QUO-07: marks a draft as sent (definer): its number, the customer names, status 'sent'
      quote_send: { Args: { p_org: string; p_quote: string }; Returns: Json };
      // APR-01 / APR-02: the quote's approval state, asking, deciding, withdrawing, and the approvals page (definers)
      quote_approval_state: { Args: { p_org: string; p_quote: string }; Returns: Json };
      approval_request_quote: { Args: { p_org: string; p_quote: string; p_note?: string | null }; Returns: Json };
      approval_decide: { Args: { p_org: string; p_request: string; p_decision: string; p_note?: string | null }; Returns: Json };
      approval_withdraw: { Args: { p_org: string; p_request: string }; Returns: Json };
      approval_inbox: { Args: { p_org: string }; Returns: Json };
      approval_waiting_count: { Args: { p_org: string }; Returns: number };
      // APR (owner (572) ב): an order's or a deal's approval state, and asking for it
      approval_state: { Args: { p_org: string; p_type: string; p_id: string }; Returns: Json };
      approval_request: { Args: { p_org: string; p_type: string; p_id: string; p_note?: string | null }; Returns: Json };
      // APR-01 credits (migration credit_approvals): asking for a credit's approval (invoker) and the credit form's state
      approval_request_credit: {
        Args: {
          p_org: string;
          p_document?: string | null;
          p_deal?: string | null;
          p_contact?: string | null;
          p_company?: string | null;
          p_amount?: number | null;
          p_note?: string | null;
        };
        Returns: Json;
      };
      approval_credit_state: {
        Args: { p_org: string; p_document?: string | null; p_deal?: string | null; p_contact?: string | null; p_company?: string | null; p_amount?: number | null };
        Returns: Json;
      };
      // ANS-644: a won deal's customer change asks for an approval (migration deal_customer_approval)
      approval_request_deal_customer: {
        Args: { p_org: string; p_deal: string; p_contact: string | null; p_company: string | null; p_note?: string | null };
        Returns: Json;
      };
      // PRV-03: what removing a person takes (owners/admins, second step) and the removal itself (pasted by hand, 020520)
      privacy_erase_preview: { Args: { p_org: string; p_type: string; p_id: string; p_extra?: Json }; Returns: Json };
      privacy_erase_person: {
        Args: { p_org: string; p_type: string; p_id: string; p_extra: Json; p_reason: string; p_deal_names?: Json; p_person_request?: boolean; p_project_files?: Json };
        Returns: Json;
      };
      // GAP-08: a quick sale in one call (invoker): customer, won deal with lines, payment, optional recorded document
      quick_sale: { Args: { p_org: string; p_sale: Json }; Returns: Json };
      // PKG-01, PKG-02
      punch_card_open: {
        Args: { p_org: string; p_contact: string; p_product: string; p_payment?: string | null; p_activate?: boolean };
        Returns: string;
      };
      punch_card_activate: { Args: { p_org: string; p_card: string; p_payment?: string | null }; Returns: undefined };
      punch_card_cancel: { Args: { p_org: string; p_card: string; p_reason: string }; Returns: undefined };
      punch_card_transfer: { Args: { p_org: string; p_card: string; p_contact: string }; Returns: undefined };
      punch_card_open_for_sale: { Args: { p_org: string; p_deal: string }; Returns: Json };
      punch_card_use_return: { Args: { p_org: string; p_use: string; p_reason: string }; Returns: undefined };
      // PKG-04: waives what the cancellation policy did to a meeting (owners, admins and managers who read it)
      meeting_policy_waive: { Args: { p_org: string; p_event: string; p_reason: string }; Returns: undefined };
      // PKG-05: whether the caller may edit a class (the meetings_update rule)
      class_editable: { Args: { p_org: string; p_meeting: string }; Returns: boolean };
      class_counts: { Args: { p_org: string; p_meetings: string[] }; Returns: Array<{ meeting_id: string; enrolled: number; waitlisted: number }> };
      // PKG-06: who may be the service recipient of a draft's punch card lines
      punch_card_recipient_options: { Args: { p_org: string; p_kind: string; p_doc: string }; Returns: Array<{ contact_id: string; name: string; how: string }> };
      // GAP-10: an empty draft that adds to an accepted quote
      quote_new_addendum: { Args: { p_org: string; p_quote: string }; Returns: string };
      // ORD-01 / ORD-03: confirm a manual draft ({number}); make a numbered order from an accepted quote or a won deal (its id)
      order_confirm: { Args: { p_org: string; p_order: string }; Returns: Json };
      order_from_quote: { Args: { p_org: string; p_quote: string }; Returns: string };
      order_from_deal: { Args: { p_org: string; p_deal: string }; Returns: string };
      // QUO-15: a copy of any quote as a new draft; {quote, skipped: [line names], discount_dropped}
      quote_duplicate: { Args: { p_org: string; p_quote: string }; Returns: Json };
      // QUO-13: replaces the open deal's lines with an accepted quote's (called by quote_win_deal); {lines}
      quote_lines_to_deal: { Args: { p_org: string; p_quote: string }; Returns: Json };
      // QUO-13: the won window of an accepted quote: the lines and the move in one transaction (invoker); {deal, lines}
      quote_win_deal: {
        Args: { p_org: string; p_quote: string; p_stage: string; p_amount_agorot: number | null; p_closed_at: string; p_custom_fields?: Json | null; p_columns?: Json | null };
        Returns: Json;
      };
      // QUO-11: cancels a sent, viewed or expired quote (whoever may edit its deal or contact)
      quote_cancel: { Args: { p_org: string; p_quote: string }; Returns: undefined };
      // QUO-11: owners and admins cancel an accepted quote, with a reason
      quote_cancel_accepted: { Args: { p_org: string; p_quote: string; p_reason: string }; Returns: undefined };
      // QUO-09: the number and fingerprint of the version the customer's page shows (service_role only, counts no view)
      quote_public_version: { Args: { p_token: string }; Returns: Json };
      // QUO-09: the customer's page decides (service_role only); every outcome is an answer {status}
      quote_public_decide: {
        Args: {
          p_token: string;
          p_decision: string;
          p_fingerprint: string;
          p_signer_name?: string | null;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_decline_reason?: string | null;
          p_ip?: string | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      // QUO-08: the same answer with the customer's choice of optional lines (places in the page's list) and the total shown
      quote_public_answer: {
        Args: {
          p_token: string;
          p_decision: string;
          p_fingerprint: string;
          p_signer_name?: string | null;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_decline_reason?: string | null;
          p_ip?: string | null;
          p_user_agent?: string | null;
          p_optional_keys?: number[] | null;
          p_accepted_total_agorot?: number | null;
        };
        Returns: Json;
      };
      // QUO-08: a question to the rep from the quote's page (service_role only)
      quote_public_question: { Args: { p_token: string; p_ip_hash?: string | null; p_text?: string | null }; Returns: Json };
      // ORD-05: the customer's link to a numbered order (create returns the token once; status never the hash), its page and
      // its answer (service_role only)
      order_link_create: { Args: { p_org: string; p_order: string }; Returns: string };
      order_link_revoke: { Args: { p_org: string; p_order: string }; Returns: boolean };
      order_link_status: { Args: { p_org: string; p_order: string }; Returns: Json };
      link_preview_public: { Args: { p_kind: string; p_token: string; p_ip_hash?: string | null }; Returns: Json };
      order_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // PRV-05: the switch (definer, owners/admins) and one view of a record (invoker, the user's session)
      sensitive_mode_set: { Args: { p_org: string; p_on: boolean }; Returns: Json };
      record_view_log: { Args: { p_org: string; p_type: string; p_id: string; p_kind?: string }; Returns: boolean };
      // PRK-05: the active members who have not signed in for p_days (definer; owners and admins; ids and times only)
      privacy_report_inactive_members: { Args: { p_org: string; p_days?: number }; Returns: Json };
      // PRK-03: who viewed, exported and deleted personal information (invoker; owners and admins by RLS)
      personal_data_access_log: {
        Args: {
          p_org: string;
          p_from: string;
          p_to: string;
          p_user?: string | null;
          p_type?: string | null;
          p_kind?: string | null;
          p_offset?: number;
          p_limit?: number;
        };
        Returns: Json;
      };
      // EML-02: an email from the record card (the person's call, invoker) and the card's list of them (definer, readers)
      record_email_send: {
        Args: { p_org: string; p_kind: string; p_record: string; p_template: string; p_files?: string[]; p_library_items?: string[] };
        Returns: Json;
      };
      record_email_queue: { Args: { p_org: string; p_kind: string; p_record: string }; Returns: Json };
      // EML-06: a card email at a chosen time (invoker over record_email_send) and the cancel of a scheduled one (definer)
      record_email_send_at: {
        Args: { p_org: string; p_kind: string; p_record: string; p_template: string; p_send_at: string; p_files?: string[]; p_library_items?: string[] };
        Returns: Json;
      };
      record_email_cancel: { Args: { p_org: string; p_job: string }; Returns: Json };
      // EML-06, owner (782) א: the open pixel and the click redirect (service_role only)
      email_track: { Args: { p_token: string; p_kind: string; p_ip_hash?: string }; Returns: Json };
      email_tracking_of_person: { Args: { p_org: string; p_lead_ids: string[]; p_contact_ids: string[] }; Returns: Json };
      // SMS-02: an SMS from the record card (the person's call, invoker) and the card's list of them (definer, readers)
      record_sms_send: { Args: { p_org: string; p_kind: string; p_record: string; p_template: string }; Returns: Json };
      record_sms_queue: { Args: { p_org: string; p_kind: string; p_record: string }; Returns: Json };
      // SMS-03: an inbound "הסר" reply (service_role only; no caller until the per-provider webhook is built)
      sms_inbound_optout: { Args: { p_org: string; p_phone: string; p_body: string }; Returns: Json };
      // SMS-01b: verifying the business's own phone as the SMS sender (code_issue: service_role, no caller yet)
      sms_sender_verify_start: { Args: { p_org: string }; Returns: Json };
      sms_sender_verify: { Args: { p_org: string; p_code: string }; Returns: Json };
      sms_sender_code_issue: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // SMS-05: the InforU sender's composer (service_role only, migration sms_compose)
      sms_job_compose: { Args: { p_job: string; p_lease: string; p_site_url: string }; Returns: Json };
      sms_quota_return: { Args: { p_job: string; p_lease: string }; Returns: Json };
      sms_balance_summary: { Args: { p_org: string }; Returns: Json };
      email_job_compose: { Args: { p_job: string; p_lease: string; p_site_url: string }; Returns: Json };
      email_quota_return: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // HEB-07 review: put back the English DRAFT counterpart of a Hebrew system template (owners/admins)
      english_template_restore: { Args: { p_org: string; p_kind: string; p_channel: string }; Returns: Json };
      // HEB-07 (687) ב: tell the owners and admins after a person's document send refused for a missing English template
      document_english_template_missing: { Args: { p_org: string; p_document: string }; Returns: number };
      // SMS-05: InforU's callbacks (service_role only, migration sms_inforu_callbacks)
      sms_delivery_status: { Args: { p_provider: string; p_items: Json }; Returns: Json };
      sms_inbound_reply: { Args: { p_provider: string; p_phone: string; p_body: string }; Returns: Json };
      // CNS-09 / CNS-10: the customer's preferences link (owners/admins mint; the public page and its routes, service_role only)
      consent_preference_link_create: { Args: { p_org: string; p_kind: string; p_id: string; p_channel: string }; Returns: string };
      consent_preference_link_for_job: { Args: { p_job: string; p_lease: string }; Returns: Json };
      consent_preferences_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      consent_preferences_submit: { Args: { p_token: string; p_mode: string; p_choices?: Json | null; p_ip_hash?: string | null }; Returns: Json };
      // BAL-04: the customer's statement link (migration statement_links)
      portal_link_create: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: string };
      portal_link_revoke: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: boolean };
      portal_link_status: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: Json };
      portal_open: { Args: { p_token: string; p_ref: string; p_ip_hash?: string | null }; Returns: Json };
      portal_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // TKT-02 portal tickets (service_role only): the customer opens a support ticket from their portal
      portal_ticket_submit: {
        Args: { p_token: string; p_ip_hash?: string | null; p_subject?: string | null; p_body?: string | null; p_honeypot?: string | null };
        Returns: Json;
      };
      statement_link_create: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: string };
      statement_link_revoke: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: boolean };
      statement_link_status: { Args: { p_org: string; p_contact?: string | null; p_company?: string | null }; Returns: Json };
      statement_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // DOC-15 (migration document_links): the customer's document link; the page and file are service_role only
      document_link_create: { Args: { p_org: string; p_document: string }; Returns: string };
      document_link_revoke: { Args: { p_org: string; p_document: string }; Returns: boolean };
      document_link_status: { Args: { p_org: string; p_document: string }; Returns: Json };
      document_links_existing: { Args: { p_org: string; p_documents: string[] }; Returns: string[] };
      // DOC-15 part 3: a person's email of the document's link (our system), and the document's emails
      document_message_send: { Args: { p_org: string; p_document: string }; Returns: Json };
      document_message_queue: { Args: { p_org: string; p_document: string }; Returns: Json };
      document_delivery_plan: { Args: { p_org: string; p_kind: string; p_id: string }; Returns: Json };
      document_send_outcomes: { Args: { p_org: string; p_documents: string[] }; Returns: Json };
      document_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      document_public_file: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // LIB-02: a library item's tracked link (writers who read the record) and the customer's page (service_role only)
      library_link_create: { Args: { p_org: string; p_item: string; p_record_type: string; p_record_id: string }; Returns: string };
      library_link_revoke: { Args: { p_org: string; p_link: string }; Returns: boolean };
      library_link_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      library_link_public_file: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // LIB-02 (293) ב: the page before a link item's site (the stored link and the business's name only)
      library_link_public_link: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // PRK-02: the business's privacy-request link (owners/admins) and the public page (service_role only)
      // AI-01 / AI-02 (migration ai_foundation): the person's own session; never prompt or output text
      ai_credit_take: { Args: { p_org: string; p_action: string; p_input_trimmed?: boolean }; Returns: Json };
      ai_usage_finish: {
        Args: {
          p_org: string;
          p_usage: string;
          p_token: string;
          p_outcome: string;
          p_model?: string | null;
          p_input_tokens?: number | null;
          p_output_tokens?: number | null;
          p_output_cut?: boolean;
        };
        Returns: Json;
      };
      ai_usage_summary: { Args: { p_org: string }; Returns: Json };
      // AUT-14 (migration ai_automation_step): whether the plan offers the automation AI step (members)
      ai_automation_status: { Args: { p_org: string }; Returns: Json };
      // AUT-14: the worker's two functions, service_role only, on the job's live lease
      ai_step_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      ai_step_record: {
        Args: {
          p_job: string;
          p_lease: string;
          p_outcome: string;
          p_text?: string | null;
          p_model?: string | null;
          p_input_tokens?: number | null;
          p_output_tokens?: number | null;
          p_input_trimmed?: boolean;
          p_output_cut?: boolean;
          p_code?: string | null;
        };
        Returns: Json;
      };
      // RVW-186 (714) ב: whether the AI subprocessor entry is in force, and its day while still ahead
      ai_availability: { Args: Record<string, never>; Returns: Json };
      // owner (815) ב: AI values in a field marked sensitive (counts only) and their cleanup
      ai_field_values_count: { Args: { p_org: string; p_field: string }; Returns: Json };
      ai_field_values_clear: { Args: { p_org: string; p_field: string; p_after?: string | null }; Returns: Json };
      api_key_create: {
        Args: { p_org: string; p_user: string; p_name: string; p_read_only: boolean; p_objects: string[]; p_expires_at?: string | null };
        Returns: Json;
      };
      api_key_revoke: { Args: { p_org: string; p_key: string }; Returns: Json };
      // CMS-04 / CMS-05 (migration commission_statements): the monthly statement, the month's overview, approval and export log
      commission_statement: { Args: { p_org: string; p_user: string; p_month: string }; Returns: Json };
      commission_overview: { Args: { p_org: string; p_month: string }; Returns: Json };
      commission_statement_approve: { Args: { p_org: string; p_user: string; p_month: string }; Returns: Json };
      commission_statement_export_log: { Args: { p_org: string; p_user: string; p_month: string; p_rows: number; p_format: string }; Returns: undefined };
      // PRJ-01 / PRJ-02 / PRJ-04 (migrations projects, project_card, time_entries)
      project_create: {
        Args: { p_org: string; p_name?: string | null; p_deal?: string | null; p_template?: string | null; p_owner?: string | null; p_start?: string | null };
        Returns: string;
      };
      // DEAL-04 (migration won_deal_project): the close window's project, only while the deal has none (created|exists, or a refusal code of WON_PROJECT_REFUSALS in won-project.ts, migration 022020)
      project_create_for_won_deal: { Args: { p_org: string; p_deal: string; p_template?: string | null }; Returns: string };
      project_progress: { Args: { p_org: string; p_ids: string[] }; Returns: { project_id: string; total: number; done: number }[] };
      // PRJ-01 owner (933) ב (migration project_template_stages): a template's own board, copied from the business-wide one
      project_template_stages_init: { Args: { p_org: string; p_template: string }; Returns: number };
      time_entry_stop: { Args: { p_org: string; p_id: string }; Returns: number | null };
      // PRJ-05 (migration project_billing): billable hours into a line of a draft order (invoker)
      // PRJ-06 (migration project_budget): budget vs actual of a project (invoker)
      project_budget: { Args: { p_org: string; p_project: string }; Returns: Json };
      // EXP-02 (migration project_profitability): a project's revenue, product cost, direct expenses and profit (invoker)
      project_profitability: { Args: { p_org: string; p_project: string }; Returns: Json };
      // PRJ-07 (migration project_status_links): the project's secret status link (definer; the page's function is service_role)
      project_status_link_create: { Args: { p_org: string; p_project: string }; Returns: string };
      project_status_link_revoke: { Args: { p_org: string; p_project: string }; Returns: boolean };
      project_status_link_status: { Args: { p_org: string; p_project: string }; Returns: Json };
      project_status_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      project_bill_hours: {
        Args: { p_org: string; p_project: string; p_entries: string[]; p_unit_price_agorot: number | null; p_order?: string | null };
        Returns: Json;
      };
      // CHN-03 (migration accountant_access): the accountant's grant and reads (definer, authenticated)
      accountant_access_invite: { Args: { p_org: string; p_email: string }; Returns: string };
      accountant_access_revoke: { Args: { p_org: string; p_id: string }; Returns: Json };
      accountant_access_answer: { Args: { p_id: string; p_accept: boolean }; Returns: string };
      accountant_home: { Args: Record<string, never>; Returns: Json };
      accountant_documents: { Args: { p_org: string; p_from: string; p_to: string; p_limit?: number; p_export?: boolean }; Returns: Json };
      accountant_document: { Args: { p_org: string; p_document: string }; Returns: Json };
      accountant_payments: { Args: { p_org: string; p_from: string; p_to: string; p_limit?: number; p_export?: boolean }; Returns: Json };
      accountant_customers: { Args: { p_org: string }; Returns: Json };
      // owner (829) ב: the invitation email (sent again by the owner; its state for owners/admins); the worker's composer (service_role)
      accountant_access_email: { Args: { p_org: string; p_id: string }; Returns: Json };
      accountant_invite_email_status: { Args: { p_org: string }; Returns: Json };
      accountant_invite_compose: { Args: { p_job: string; p_lease: string }; Returns: Json };
      // owner (828) ב: a document's file: the person's one-time ticket, then the one service_role function
      accountant_file_ticket: { Args: { p_org: string; p_file: string }; Returns: Json };
      accountant_file: { Args: { p_ticket: string; p_user: string }; Returns: Json };
      accountant_ledger: {
        Args: { p_org: string; p_contact: string | null; p_company: string | null; p_from: string; p_to: string; p_export?: boolean };
        Returns: Json;
      };
      // API-04 (migration outgoing_webhooks): owners/admins manage; the two delivery functions are service_role only
      webhook_create: {
        Args: { p_org: string; p_id: string; p_name: string; p_url: string; p_events: string[]; p_secret_ciphertext: string; p_secret_hint: string };
        Returns: Json;
      };
      webhook_update: { Args: { p_org: string; p_webhook: string; p_name: string; p_url: string; p_events: string[] }; Returns: Json };
      webhook_set_active: { Args: { p_org: string; p_webhook: string; p_active: boolean }; Returns: Json };
      webhook_secret_set: { Args: { p_org: string; p_webhook: string; p_secret_ciphertext: string; p_secret_hint: string }; Returns: Json };
      webhook_test: { Args: { p_org: string; p_webhook: string }; Returns: Json };
      // RVW-189 / owner (816) ג (migration webhook_drops): owners/admins, counts of events not sent in the last 7 days
      webhook_drop_summary: { Args: { p_org: string }; Returns: Json };
      webhook_delivery_claim: { Args: { p_job: string; p_lease: string }; Returns: Json };
      webhook_delivery_record: { Args: { p_job: string; p_lease: string; p_ok: boolean; p_http: number | null; p_code: string | null }; Returns: Json };
      // API-02 (migration public_api): service_role only; p_token_sha256 is the hex SHA-256 of the presented key
      api_rate_take: { Args: { p_token_sha256: string; p_ip_hash?: string | null }; Returns: Json };
      api_list: { Args: { p_token_sha256: string; p_object: string; p_params?: Json }; Returns: Json };
      api_get: { Args: { p_token_sha256: string; p_object: string; p_id: string }; Returns: Json };
      api_create: { Args: { p_token_sha256: string; p_object: string; p_body: Json; p_idempotency_key?: string | null }; Returns: Json };
      api_update: { Args: { p_token_sha256: string; p_object: string; p_id: string; p_body: Json; p_idempotency_key?: string | null }; Returns: Json };
      api_delete: { Args: { p_token_sha256: string; p_object: string; p_id: string; p_idempotency_key?: string | null }; Returns: Json };
      api_upsert: { Args: { p_token_sha256: string; p_object: string; p_body: Json; p_idempotency_key?: string | null }; Returns: Json };
      privacy_request_link_create: { Args: { p_org: string }; Returns: string };
      privacy_request_link_revoke: { Args: { p_org: string }; Returns: boolean };
      privacy_request_link_status: { Args: { p_org: string }; Returns: Json };
      privacy_request_page: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      privacy_request_submit: { Args: { p_token: string; p_payload: Json; p_ip_hash?: string | null; p_is_spam?: boolean }; Returns: Json };
      statement_staff_view: { Args: { p_org: string; p_contact: string | null; p_company: string | null }; Returns: Json };
      order_public_decide: {
        Args: {
          p_token: string;
          p_decision: string;
          p_fingerprint: string;
          p_signer_name?: string | null;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_decline_reason?: string | null;
          p_ip?: string | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      // QUO-12: a newer version of a sent quote, as a draft copy (its id)
      quote_new_version: { Args: { p_org: string; p_quote: string }; Returns: string };
      // QUO-08: the customer's link (create returns the token once; status never the hash) and its page (service_role only)
      quote_link_create: { Args: { p_org: string; p_quote: string }; Returns: string };
      quote_link_revoke: { Args: { p_org: string; p_quote: string }; Returns: boolean };
      quote_link_status: { Args: { p_org: string; p_quote: string }; Returns: Json };
      // QUO-18 (migration quote_message_send): a sent quote to its customer by email or SMS, and its messages' state
      quote_message_send: { Args: { p_org: string; p_quote: string; p_channel: string; p_template: string }; Returns: Json };
      quote_message_queue: { Args: { p_org: string; p_quote: string }; Returns: Json };
      quote_public: { Args: { p_token: string }; Returns: Json };
      // QUO-06 follow-ups: the person's right (their own session); the server's write (service_role only); the customer's
      // download of the shown version's stored PDF (service_role only)
      quote_pdf_allowed: { Args: { p_org: string; p_quote: string }; Returns: boolean };
      // QUO-06 follow-up (answer 1 (ג)): may the caller have a PDF kept without a fingerprint made again (their own session)
      quote_pdf_remake_allowed: { Args: { p_org: string; p_quote: string }; Returns: boolean };
      // PKG-06 (owner (172) ב): after a service recipient's erasure removed the PDF as sent of a closed quote, may the caller
      // have it made again (their own session); is the next PDF of a quote or order such a remake (footer)
      quote_pdf_recipient_remake_allowed: { Args: { p_org: string; p_quote: string }; Returns: boolean };
      recipient_pdf_remake_pending: { Args: { p_org: string; p_quote?: string | null; p_order?: string | null }; Returns: boolean };
      // second review M1: a stored file made again after that erasure (the staff label of an accepted quote's file)
      recipient_pdf_remade: { Args: { p_org: string; p_file: string }; Returns: boolean };
      // owner (175) ג (021190): a quote's state as sent, for those who may have its PDF made; whether a readable quote keeps one
      quote_sent_state: { Args: { p_org: string; p_quote: string }; Returns: Json };
      quote_has_sent_state: { Args: { p_org: string; p_quote: string }; Returns: boolean };
      // owner (690) ב (021471): the language a remake of a document's stored PDF is made in ('he' when none was kept; null
      // when the document cannot be read)
      pdf_kept_locale: {
        Args: { p_org: string; p_quote?: string | null; p_order?: string | null; p_signature_document?: string | null };
        Returns: string | null;
      };
      quote_pdf_store: { Args: { p_org: string; p_quote: string; p_user: string; p_size: number; p_sha256: string; p_name: string; p_path?: string | null }; Returns: Json };
      quote_public_pdf: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // QUO-09 signed PDF: staff's right and the signature block to render (their own session); the server's write for staff
      // (service_role only); the customer's route: what to render and the write (both service_role only)
      quote_signed_pdf_allowed: { Args: { p_org: string; p_quote: string }; Returns: Json };
      quote_signed_pdf_store: {
        Args: { p_org: string; p_quote: string; p_user: string; p_size: number; p_sha256: string; p_name: string; p_path?: string | null; p_fingerprint?: string | null };
        Returns: Json;
      };
      quote_signed_pdf_public: { Args: { p_token: string }; Returns: Json };
      // SGN-02: sending a document for signature from a record, a new link, cancelling (the person's session); the customer's
      // page and signature (service_role only); the signed PDF: what to render and the write (customer's route, service_role
      // only), staff's right (their session) and the write for staff (service_role only)
      signature_document_send: {
        Args: { p_org: string; p_template: string; p_record_type: string; p_record_id: string; p_title: string; p_body: string; p_valid_days?: number | null };
        Returns: Json;
      };
      // (224) ב: the template filled by the database for the record, in segments (the sending rights)
      signature_document_draft: { Args: { p_org: string; p_template: string; p_record_type: string; p_record_id: string }; Returns: Json };
      signature_document_link: { Args: { p_org: string; p_doc: string }; Returns: string };
      // review 3: the ids of the documents that name these leads and contacts (owners and admins; the person export)
      signature_documents_naming: { Args: { p_org: string; p_ids: string[] }; Returns: string[] };
      signature_document_cancel: { Args: { p_org: string; p_doc: string }; Returns: boolean };
      // SGN-04: a signed document's last day and renewal day (whoever may edit its record)
      signature_document_set_validity: { Args: { p_org: string; p_doc: string; p_valid_until: string | null; p_renewal_on: string | null }; Returns: Json };
      // SGN-05 (538) ב: the values the signer filled in, for the sender and owners/admins (021404)
      signature_signer_values: { Args: { p_org: string; p_docs: string[] }; Returns: Json };
      signature_public: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      signature_public_sign: {
        Args: {
          p_token: string;
          p_fingerprint: string;
          p_signer_name: string;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_ip?: string | null;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      signature_pdf_public: { Args: { p_token: string }; Returns: Json };
      // SGN-07: in-person signing on the rep's device (the rep's session; the sending right), and the signed PDF's source for
      // the rep who was present, within the hour
      signature_in_person_sign: {
        Args: {
          p_org: string;
          p_doc: string;
          p_fingerprint: string;
          p_signer_name: string;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_user_agent?: string | null;
        };
        Returns: Json;
      };
      signature_in_person_pdf_allowed: { Args: { p_org: string; p_doc: string }; Returns: Json };
      quote_in_person_open: { Args: { p_org: string; p_quote: string }; Returns: Json };
      quote_in_person_accept: {
        Args: {
          p_org: string;
          p_quote: string;
          p_fingerprint: string;
          p_signer_name?: string | null;
          p_id_number?: string | null;
          p_signature_kind?: string | null;
          p_signature_image?: string | null;
          p_wording_version?: string | null;
          p_agreed?: boolean;
          p_user_agent?: string | null;
          p_optional_keys?: number[] | null;
          p_accepted_total_agorot?: number | null;
        };
        Returns: Json;
      };
      quote_in_person_pdf_allowed: { Args: { p_org: string; p_quote: string }; Returns: Json };
      // (290) ב: the customer declines the quote on the rep's device (the device's IP comes in the x-crm-device-ip header)
      quote_in_person_decline: {
        Args: { p_org: string; p_quote: string; p_fingerprint: string; p_signer_name?: string | null; p_decline_reason?: string | null; p_user_agent?: string | null };
        Returns: Json;
      };
      // (223) ב: the customer's download of the signed PDF (service_role only)
      signature_public_pdf: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      signature_pdf_public_store: { Args: { p_token: string; p_size: number; p_sha256: string; p_path?: string | null; p_fingerprint?: string | null }; Returns: Json };
      signature_pdf_allowed: { Args: { p_org: string; p_doc: string }; Returns: Json };
      signature_pdf_store: {
        Args: { p_org: string; p_doc: string; p_user: string; p_size: number; p_sha256: string; p_path?: string | null; p_fingerprint?: string | null };
        Returns: Json;
      };
      quote_signed_pdf_public_store: {
        Args: { p_token: string; p_size: number; p_sha256: string; p_name: string; p_path?: string | null; p_fingerprint?: string | null };
        Returns: Json;
      };
      // ORD-05 PDF: the person's right (their own session); the server's write (service_role only); the customer's download of
      // the order's stored PDF (service_role only)
      order_pdf_allowed: { Args: { p_org: string; p_order: string }; Returns: boolean };
      order_pdf_store: {
        Args: { p_org: string; p_order: string; p_user: string; p_size: number; p_sha256: string; p_name: string; p_path?: string | null; p_content_stamp?: string | null };
        Returns: Json;
      };
      order_public_pdf: { Args: { p_token: string; p_ip_hash?: string | null }; Returns: Json };
      // PRM-01 follow-up: a member with the import permission undoes their own import ({done, kept})
      undo_own_import: { Args: { p_org: string; p_job: string }; Returns: Json };
      log_list_export: { Args: { p_org: string; p_object: string; p_format: string; p_rows: number; p_scope: string; p_filters: Json }; Returns: undefined };
      // platform admin (migration 0013): each checks the platform role and aal2 itself
      support_session_info: { Args: { p_org: string }; Returns: Json };
      platform_me: { Args: Record<string, never>; Returns: Json };
      platform_list_orgs: {
        Args: { p_search?: string | null; p_status?: string | null; p_plan?: string | null; p_limit?: number; p_offset?: number };
        Returns: Json;
      };
      platform_org: { Args: { p_org: string }; Returns: Json };
      platform_update_subscription: {
        Args: { p_org: string; p_plan_key: string; p_seats: number | null; p_trial_ends_at: string | null; p_reason: string };
        Returns: undefined;
      };
      platform_set_overrides: { Args: { p_org: string; p_limits: Json; p_features: Json; p_reason: string }; Returns: undefined };
      platform_set_org_status: { Args: { p_org: string; p_status: OrgStatus; p_reason: string }; Returns: undefined };
      platform_update_plan: {
        Args: {
          p_key: string;
          p_name_he: string;
          p_price_monthly_agorot: number;
          p_price_annual_agorot: number;
          p_limits: Json;
          p_features: Json;
          p_is_public: boolean;
        };
        Returns: undefined;
      };
      platform_metrics: { Args: Record<string, never>; Returns: Json };
      platform_set_plan_availability: { Args: { p_key: string; p_availability: string }; Returns: undefined };
      // ADM-01: VAT rates from the platform panel (platform owner, future days only)
      platform_add_vat_rate: { Args: { p_effective_from: string; p_rate_bp: number; p_note?: string | null }; Returns: string };
      platform_update_vat_rate: { Args: { p_id: string; p_effective_from: string; p_rate_bp: number; p_note?: string | null }; Returns: string };
      platform_remove_vat_rate: { Args: { p_id: string }; Returns: undefined };
      // DEAL-12: the platform owner (aal2) sets a currency's rate of a day
      platform_set_exchange_rate: { Args: { p_currency: string; p_rate_on: string; p_rate: number; p_source?: string }; Returns: undefined };
      // ADM-01: the platform owner (aal2) manages the subprocessors list
      platform_add_subprocessor: {
        Args: { p_name: string; p_purpose: string; p_data_categories: string; p_location: string | null; p_website: string | null; p_effective_from: string };
        Returns: string;
      };
      platform_update_subprocessor: {
        Args: { p_id: string; p_name: string; p_purpose: string; p_data_categories: string; p_location: string | null; p_website: string | null; p_effective_from: string };
        Returns: string;
      };
      platform_remove_subprocessor: { Args: { p_id: string }; Returns: undefined };
      platform_end_subprocessor: { Args: { p_id: string; p_ends_on: string | null }; Returns: undefined };
      // every entry, removed ones included, for all platform staff
      platform_list_subprocessors: { Args: Record<string, never>; Returns: SubprocessorRow[] };
      // ADM-04: system banners (platform owner/support add and end; every platform role lists; members read their business's)
      platform_add_system_banner: {
        Args: {
          p_body: string;
          p_severity: string;
          p_dismissable: boolean;
          p_starts_at: string | null;
          p_ends_at: string;
          p_target_kind: string;
          p_orgs: string[] | null;
          p_plan: string | null;
        };
        Returns: string;
      };
      platform_end_system_banner: { Args: { p_id: string }; Returns: undefined };
      platform_list_system_banners: { Args: Record<string, never>; Returns: Json };
      // [{ id, body, severity: info | warning, dismissable }], at most 3; [] to a non-member
      system_banners_for: { Args: { p_org: string }; Returns: Json };
      system_banner_dismiss: { Args: { p_org: string; p_banner: string }; Returns: undefined };
      // ADM-06: templates managed from the platform panel (every platform role reads; the platform owner saves new versions)
      platform_list_templates: { Args: Record<string, never>; Returns: Json };
      platform_industry_template: { Args: { p_key: string }; Returns: Json };
      platform_automation_template: { Args: { p_key: string }; Returns: Json };
      platform_automation_template_version: { Args: { p_key: string; p_version: number }; Returns: Json };
      platform_save_industry_template: {
        Args: { p_key: string; p_kind: string; p_body: Json; p_products: Json | null; p_note: string | null };
        Returns: Json;
      };
      platform_restore_industry_template: { Args: { p_key: string; p_version: number }; Returns: Json };
      // ADM-06 (616) ב, (617) ב: a draft becomes current only when published; a key can be hidden from new businesses
      platform_publish_industry_template: { Args: { p_key: string; p_version: number }; Returns: Json };
      platform_publish_automation_template: { Args: { p_key: string; p_version: number }; Returns: Json };
      platform_set_industry_template_hidden: { Args: { p_key: string; p_hidden: boolean }; Returns: boolean };
      platform_set_automation_template_hidden: { Args: { p_key: string; p_hidden: boolean }; Returns: boolean };
      platform_save_automation_template: {
        Args: { p_key: string; p_title: string; p_description: string; p_missing: string | null; p_rule: Json; p_db_rule: Json; p_note: string | null };
        Returns: Json;
      };
      // the current version of every industry template / kit and automation template, to any signed-in person
      industry_templates_current: { Args: Record<string, never>; Returns: Json };
      automation_templates_current: { Args: Record<string, never>; Returns: Json };
      // ADM-06: rollout flags (the platform owner sets; members read the keys on for their business)
      platform_list_rollout_flags: { Args: Record<string, never>; Returns: Json };
      platform_set_rollout_flag: {
        Args: { p_key: string; p_description: string; p_percent: number; p_enabled: boolean; p_allow: string[]; p_deny: string[] };
        Returns: undefined;
      };
      rollout_flags_for: { Args: { p_org: string }; Returns: string[] };
      // ADM-06 (618) ב, (620) א: the industry pages' published kits, public fields only (service_role only)
      industry_kits_public: { Args: Record<string, never>; Returns: Json };
      // TRU-01: the roadmap (platform owner/support write; every platform role lists with vote counts; members read and vote)
      platform_add_roadmap_item: {
        Args: { p_title: string; p_description: string; p_status: string; p_published: boolean; p_sort_order: number; p_request_ids: string[] };
        Returns: string;
      };
      platform_update_roadmap_item: {
        Args: { p_id: string; p_title: string; p_description: string; p_status: string; p_published: boolean; p_sort_order: number; p_request_ids: string[] };
        Returns: undefined;
      };
      // [{ id, title, description, status, published, sort_order, request_ids, votes, created_at, updated_at }]
      platform_list_roadmap_items: { Args: Record<string, never>; Returns: Json };
      // TRU-05 (owner (604) ב): counts one sign-in of the caller; true when counted
      record_sign_in: { Args: Record<string, never>; Returns: boolean };
      // owner (1043) ב: the caller seen today in a business frame (a day row, never a sign-in); false when not counted
      record_page_day: { Args: { p_org: string }; Returns: boolean };
      // TRU-05: {<org id>: {facts, score, band, weakening, reasons}} (at most 200 ids; every platform role)
      platform_org_health: { Args: { p_orgs: string[] }; Returns: Json };
      // TRU-05: one page of businesses: {summary, offset, limit, checked, next_offset, rows} (weak or weakening ones)
      platform_health_watch: { Args: { p_limit?: number; p_offset?: number }; Returns: Json };
      // ADM-07: unit prices (platform owner sets, logged; finance and the owner read) and cost against payment per month
      platform_set_unit_price: { Args: { p_key: string; p_price: number | null }; Returns: undefined };
      // WA-06 (owner (751) א): the WhatsApp wallet (prices and packs set by the platform owner, aal2; staff read)
      platform_set_whatsapp_price: { Args: { p_category: string; p_meta_cost: number | null; p_price: number | null }; Returns: undefined };
      platform_set_whatsapp_packs: { Args: { p_packs: number[] }; Returns: Json };
      platform_whatsapp_prices: { Args: Record<string, never>; Returns: Json };
      platform_whatsapp_balance: { Args: { p_org: string }; Returns: Json };
      platform_whatsapp_grant: { Args: { p_org: string; p_amount: number; p_note: string | null }; Returns: Json };
      whatsapp_prices_for: { Args: { p_org: string }; Returns: Json };
      whatsapp_balance_summary: { Args: { p_org: string }; Returns: Json };
      billing_whatsapp_pack_quote: { Args: { p_org: string; p_amount: number }; Returns: Json };
      billing_whatsapp_pack_begin: { Args: { p_org: string; p_key: string; p_amount: number; p_shown_total: number }; Returns: Json };
      platform_set_ai_pack_price: { Args: { p_credits: number; p_price: number | null }; Returns: undefined };
      platform_ai_pack_prices: { Args: Record<string, never>; Returns: Json };
      platform_ai_credit_balance: { Args: { p_org: string }; Returns: Json };
      billing_ai_packs: { Args: { p_org: string }; Returns: Json };
      billing_ai_pack_quote: { Args: { p_org: string; p_credits: number }; Returns: Json };
      billing_ai_pack_begin: { Args: { p_org: string; p_key: string; p_credits: number; p_shown_total: number }; Returns: Json };
      // BIL-13 storage add-ons (021632)
      platform_set_storage_addon_price: { Args: { p_gb: number; p_price: number | null }; Returns: undefined };
      platform_storage_addon_prices: { Args: Record<string, never>; Returns: Json };
      billing_storage_addons: { Args: { p_org: string }; Returns: Json };
      billing_storage_addon_quote: { Args: { p_org: string; p_gb: number | null }; Returns: Json };
      billing_storage_addon_set: { Args: { p_org: string; p_key: string; p_gb: number | null; p_shown_total: number | null }; Returns: Json };
      platform_unit_prices: { Args: Record<string, never>; Returns: Json };
      // backlog 24: the quarterly Meta cost reminder (owner and finance, aal2)
      platform_meta_cost_review: { Args: Record<string, never>; Returns: Json };
      platform_meta_cost_checked: { Args: { p_quarter: string }; Returns: undefined };
      // OPS-11: product usage counts per period and capability, totals and a page of businesses (ids only); logged
      platform_product_usage: {
        Args: { p_from: string; p_to: string; p_grain?: string; p_org?: string | null; p_limit?: number; p_offset?: number };
        Returns: Json;
      };
      platform_org_costs: { Args: { p_month: string; p_org?: string | null; p_limit?: number; p_offset?: number; p_months?: number }; Returns: Json };
      // DOC-06's removed sandbox probe (owner (500)): the function stays, executable by no client role since 021378
      platform_log_morning_probe: {
        Args: { p_org: string; p_phase: string; p_result: string | null; p_client_id: string | null; p_document_ids: string[] | null; p_steps: Json | null };
        Returns: undefined;
      };
      // [{ id, title, description, status, votes, voted, can_vote }]; [] to a non-member
      roadmap_items_for: { Args: { p_org: string }; Returns: Json };
      // { votes, voted }
      roadmap_vote: { Args: { p_org: string; p_item: string; p_vote: boolean }; Returns: Json };
      // ADM-05: support requests on the platform panel (platform owner and support)
      // { total, counts: { open, in_progress, closed }, rows: [{ id, organization_id, organization_name, requester_*, category,
      //   subject, message, page_path, status, created_at, status_changed_at, notes: [{ id, body, author_name, created_at }] }] }
      platform_list_support_requests: { Args: { p_status?: string | null; p_limit?: number; p_offset?: number }; Returns: Json };
      platform_set_support_request_status: { Args: { p_id: string; p_status: string }; Returns: undefined };
      platform_add_support_request_note: { Args: { p_id: string; p_body: string }; Returns: string };
      // ADM-05 / owner (48) ג: the dashboard's counter { open, in_progress } (platform owner and support)
      platform_email_health: { Args: Record<string, never>; Returns: Json };
      platform_support_request_counts: { Args: Record<string, never>; Returns: Json };
      // how many notices an announcement sends now (one per business per active owner); platform owner
      platform_subprocessor_audience: { Args: Record<string, never>; Returns: number };
      // service_role only (the public page): { entries: [{ name, purpose, country, data_categories, effective_from, ends_on }],
      // updated_on: YYYY-MM-DD | null }, or { refused: "rate" } above 60 reads a minute
      subprocessors_public_page: { Args: Record<string, never>; Returns: Json };
      platform_plan_waitlist: { Args: Record<string, never>; Returns: Json };
      // CNS: hash key and paused erasures, for the panel's alert (platform owner and support)
      platform_consent_health: { Args: Record<string, never>; Returns: Json };
      // BIL-08: the trial-end switch (owner changes it; every platform role reads it)
      platform_trial_end_status: { Args: Record<string, never>; Returns: Json };
      platform_set_trial_end: { Args: { p_enabled: boolean }; Returns: Json };
      // BIL-09 (0162): 'cancelled' 90 days after suspension, OFF by default
      platform_suspension_cancel_status: { Args: Record<string, never>; Returns: Json };
      platform_set_suspension_cancel: { Args: { p_enabled: boolean }; Returns: Json };
      // BIL-11: deleting a business 90 days after its subscription ended, OFF by default
      platform_subscription_end_deletion_status: { Args: Record<string, never>; Returns: Json };
      platform_set_subscription_end_deletion: { Args: { p_enabled: boolean }; Returns: Json };
      platform_stop_subscription_end_deletion: { Args: { p_org: string }; Returns: Json };
      // new-lead notices to the owner of a suspended business (0163), OFF by default
      platform_suspended_lead_notices_status: { Args: Record<string, never>; Returns: Json };
      platform_set_suspended_lead_notices: { Args: { p_enabled: boolean }; Returns: Json };
      // null, or { phase: 'grace' | 'read_only', read_only_on, closes_on } (local YYYY-MM-DD days) for a member
      trial_end_notice: { Args: { p_org: string }; Returns: Json };
      platform_staff_list: { Args: Record<string, never>; Returns: Json };
      platform_set_staff: { Args: { p_email: string; p_role: PlatformRole | null }; Returns: undefined };
      platform_log_list: { Args: { p_org?: string | null; p_limit?: number }; Returns: Json };
      platform_open_support: { Args: { p_org: string }; Returns: string };
      // service-role only (the app's push dispatcher)
      claim_push_notifications: {
        Args: { p_limit?: number };
        // [{ id, organization_id, user_id, title, body, entity_type, entity_id, organization_name, type, lead_actions }]
        Returns: Json;
      };
      // stored files of deleted rows (migration 0021), service role only
      claim_orphan_files: { Args: { p_limit?: number }; Returns: Json };
      // FXS-07: the uploader, after the upload: { ok: true } | { ok: false, reason: missing|empty|size|type|quota }
      confirm_file_upload: { Args: { p_org: string; p_file: string }; Returns: Json };
      // PRV-02: owners and admins, before a person's export is handed over
      log_person_export: { Args: { p_org: string; p_kind: string; p_id: string; p_rows: number; p_files: number }; Returns: undefined };
      // every bucket (USR-01, migration avatar_cleanup): [{ bucket, path }]
      claim_orphan_objects: { Args: { p_limit?: number }; Returns: Json };
      finish_orphan_files: { Args: { p_paths: string[] }; Returns: number };
      // OPS-04 (service_role only): the worker route's queue calls. claim_jobs answers [{id, lease, kind, organization_id,
      // payload, attempt}]; finish_job answers 'done' | 'failed' | 'dead' | 'released' | 'stale'; job_message_may_send answers
      // {may_send: true} | {may_send: false, reason} and never an address or a name
      // MSG-01: p_channels = the channels with a provider (null = all)
      claim_jobs: { Args: { p_kinds: string[]; p_limit?: number; p_lease_seconds?: number; p_channels?: string[] }; Returns: Json };
      // IMP-04 (service_role only, live lease only): a background job's begin (the person's claims after the checks, or
      // {ok: false, reason}), its progress and its end ('ok' | 'ended' | 'stale' | 'cancelled' | 'invalid')
      background_job_begin: { Args: { p_job: string; p_lease: string; p_legal_version: string }; Returns: Json };
      // owner (160) א: asked before every signing of the person's token; {ok, claims} or {ok: false, reason}
      background_job_token: { Args: { p_job: string; p_lease: string; p_legal_version: string }; Returns: Json };
      background_job_progress: { Args: { p_job: string; p_lease: string; p_rows_done: number; p_counts: Json; p_import_job?: string }; Returns: string };
      background_job_end: {
        Args: { p_job: string; p_lease: string; p_ok: boolean; p_counts?: Json; p_message?: string; p_file_path?: string };
        Returns: string;
      };
      // IMP-04: the person's own order: the uploaded file goes to the queue; cancel answers whether it was still open
      background_request_submit: { Args: { p_org: string; p_request: string }; Returns: Json };
      background_request_cancel: { Args: { p_org: string; p_request: string }; Returns: boolean };
      finish_job: {
        Args: {
          p_job: string;
          p_lease: string;
          p_ok: boolean;
          p_error?: string;
          p_final?: boolean;
          p_started?: boolean;
          // MSG-03: the provider's receipt of a sent message
          p_provider?: string;
          p_provider_message_id?: string;
          p_provider_error_code?: string;
        };
        Returns: string;
      };
      job_message_may_send: { Args: { p_job: string; p_lease: string }; Returns: Json };
      run_automation_now: {
        Args: { p_automation_id: string; p_entity_id: string };
        // { status, steps }
        Returns: Json;
      };
      // AUT-03: the card's manual rules ([{id, name}]) and running one ({ok, status} | {ok: false, reason})
      manual_automations: { Args: { p_org: string; p_entity: string; p_record: string }; Returns: Json };
      run_manual_automation: { Args: { p_org: string; p_automation: string; p_record: string }; Returns: Json };
      // AUT-11: the newest 20 versions of a rule ([{version_no, name, trigger_type, ..., saved_by, saved_at, restored_from}])
      automation_versions: { Args: { p_org: string; p_automation: string }; Returns: Json };
      // AUT-11: an ordinary save of a version under the caller's rights ({ok, unchanged} or {ok: false, reason})
      automation_version_restore: { Args: { p_org: string; p_automation: string; p_version: number }; Returns: Json };
      convert_lead: {
        Args: {
          p_lead_id: string;
          p_create_deal?: boolean;
          p_deal_name?: string | null;
          p_amount_agorot?: number;
        };
        Returns: Json;
      };
    };
    Enums: {
      membership_role: MembershipRole;
      membership_status: MembershipStatus;
      seat_type: SeatType;
      org_status: OrgStatus;
      record_visibility: RecordVisibility;
      view_scope: ViewScope;
      subscription_status: SubscriptionStatus;
      billing_cycle: BillingCycle;
      stage_kind: StageKind;
      lead_status_kind: LeadStatusKind;
      task_status: TaskStatus;
    };
    CompositeTypes: { [_ in never]: never };
  };
};
