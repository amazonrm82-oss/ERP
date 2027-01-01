// Plan keys, prices and states (owner's pricing of 13 October 2026; it replaces the
// temporary "everything open, high values" defaults). Mirrors migrations plan_pricing
// (the seed), plan_trial_built_with (the changes of the owner's later decisions) and
// plan_review_fixes, lead_distribution_plan, campaign_costs_plan, punch_cards_plan, meta_leads_plan, meeting_customer_reminders, document_templates, sms_b_send, review_requests, business_page, free_plan_quotes, recurring_billing, prefill_forms, sms_packs, validation_rules, computed_fields, branches, automation_chaining, approvals, record_shares, api_keys, public_api, whatsapp_inbound, ad_platforms, recurring_auto_charge, email_tracking_plan, accountant_access, expenses, customer_prices, bulk_price_update, coupons, stage_checklists, call_scripts, forecast_categories, hebrew_dates, nps_surveys, referral_links, quote_alternatives, order_deliveries, commissions, projects, time_entries, tickets, ticket_replies_knowledge_base, campaigns, customer_portal, group_balance, booking_waitlist_deposits, cancellation_policy, group_classes, wave5_plan_keys (the owner's answer (967)), agency_reports, shared_inbox, shared_inbox_source_plans (the owner's answer (999)) and agency_reports_plan (owner (1014) ב) and calendar_resources (owner (902) ב) (the latest app.plan_key_defaults(): calendar_resources): PLAN_VALUES = the seed with
// plan_review_fixes, lead_distribution_plan, campaign_costs_plan, punch_cards_plan, meta_leads_plan, meeting_customer_reminders, document_templates, sms_b_send, review_requests, business_page, free_plan_quotes, recurring_billing, prefill_forms, sms_packs, validation_rules, computed_fields, branches, automation_chaining, approvals, record_shares, api_keys, public_api, whatsapp_inbound, ad_platforms, recurring_auto_charge, email_tracking_plan, accountant_access, expenses, customer_prices, bulk_price_update, coupons, stage_checklists, call_scripts, forecast_categories, hebrew_dates, nps_surveys, referral_links, quote_alternatives, order_deliveries, commissions, projects, time_entries, tickets, ticket_replies_knowledge_base, campaigns, customer_portal, group_balance, booking_waitlist_deposits, cancellation_policy, group_classes, wave5_plan_keys (the owner's answer (967)), agency_reports, shared_inbox, shared_inbox_source_plans (the owner's answer (999)), agency_reports_plan (owner (1014) ב) and field_service (FSM-01) (the latest app.plan_key_defaults(): field_service): PLAN_VALUES = the seed with
// those changes, PLAN_KEY_FALLBACK = the latest app.plan_key_defaults().
// tests/unit/plan-keys.test.ts reads the migrations and compares; keep them in step.
//
// Every limit and flag is its own key in plans.limits / plans.features, editable in
// the admin panel without code, with per-organization overrides on subscriptions.
// A limit of null means no cap. A module checks its own key in the database
// (app.org_has_feature / app.org_limit, hints 'feature:<key>' / 'limit:<key>').
//
// Per-user quotas: a limit key that contains "_per_user" is per paid (full) seat; the
// quota code multiplies it by the paid seats (paidSeatCount below: the seats bought in the
// subscription, else the active full seats while none are bought; owner, 18 October 2026,
// = app.paid_seat_count) and adds the business-wide key of the
// same quota when there is one (orgAllowance below). Every other key is per business.
// Example: AI credits = ai_credits_per_month + ai_credits_per_user_per_month x seats.

export const PRICE_UNITS = ["org", "seat"] as const;
export type PriceUnit = (typeof PRICE_UNITS)[number];

export const PLAN_AVAILABILITIES = ["hidden", "coming_soon", "available"] as const;
export type PlanAvailability = (typeof PLAN_AVAILABILITIES)[number];

/** The plans that are sold (the free plan is hidden and keeps its own values). */
export const SOLD_PLANS = ["personal", "basic", "pro", "business"] as const;
export type SoldPlan = (typeof SOLD_PLANS)[number];

type PlanValues = {
  price_monthly_agorot: number;
  price_annual_agorot: number;
  price_unit: PriceUnit;
  availability: PlanAvailability;
  position: number;
  limits: Record<string, number | null>;
  features: Record<string, boolean>;
};

const byPlan = <T>(personal: T, basic: T, pro: T, business: T): Record<SoldPlan, T> => ({ personal, basic, pro, business });

// value per plan: personal / basic / pro / business
const LIMITS: Record<string, Record<SoldPlan, number | null>> = {
  max_users: byPlan(2, null, null, null),
  max_records: byPlan(10000, 25000, 250000, 1000000),
  max_pipelines: byPlan(1, 3, 15, null),
  max_custom_fields_per_object: byPlan(20, 50, 200, 500),
  max_active_automations: byPlan(5, 20, 100, 300),
  max_automation_runs_per_month: byPlan(1000, 5000, 50000, 250000),
  max_forms: byPlan(2, 5, null, null),
  storage_gb: byPlan(2, 10, 50, 200),
  audit_log_days: byPlan(30, 30, 365, 730),
  // temporary until an AI provider is chosen
  ai_credits_per_month: byPlan(100, 0, 0, 0),
  ai_credits_per_user_per_month: byPlan(0, 300, 1000, 3000),
  max_pdf_per_month: byPlan(200, 1000, 3000, 10000),
  max_customer_emails_per_month: byPlan(1000, 2000, 5000, 15000),
  max_customer_emails_per_day: byPlan(100, 200, 500, 1500),
  max_products: byPlan(100, 500, 5000, 50000),
  max_booking_pages: byPlan(2, 0, 0, 0),
  max_booking_pages_per_user: byPlan(0, 1, 5, 5),
  max_teams: byPlan(0, 2, null, null),
  max_whatsapp_numbers: byPlan(1, 1, 3, 10),
  view_seats_per_paid_seat: byPlan(0, 0, 1, 1),
  max_custom_reports: byPlan(0, 10, 50, null),
  max_custom_objects: byPlan(0, 0, 3, 20),
  // owner, 13 October 2026 (second decision): wave 2 capabilities not in the pricing table
  max_price_lists: byPlan(1, 3, 20, 100), // besides the default price list
  max_quote_templates: byPlan(3, 10, 50, 200),
  max_segments: byPlan(3, 10, 50, 200),
  max_qr_codes: byPlan(5, 20, 100, 500),
  max_site_widgets: byPlan(1, 3, 10, 50),
  max_business_cards_per_user: byPlan(1, 1, 1, 1),
  // team booking pages, separate from the personal ones (max_booking_pages_per_user)
  max_booking_team_pages: byPlan(0, 0, 10, 50),
  // SGN-01/SGN-02 (owner, 3 November 2026, answer (67) ג): documents sent for signature a month
  max_signatures_per_month: byPlan(0, 20, 100, null),
  // SMS-06 (owner (437) א, 18 November 2026): no monthly SMS in any plan; every segment is paid from the prepaid balance
  // (migration sms_packs). The key stays, 0, and is no longer read.
  max_sms_per_month: byPlan(0, 0, 0, 0),
  // API-03 (owner (635) א, migration public_api): requests a minute per key and a day per business
  max_api_requests_per_minute: byPlan(0, 0, 60, 300),
  max_api_requests_per_day: byPlan(0, 0, 10000, 100000),
  // owner (331) א, 12 November 2026: quotes SENT a month; no cap in the sold plans (the hidden free plan: 3)
  max_quotes_per_month: byPlan(null, null, null, null),
};

const ALL = byPlan(true, true, true, true);
const BASIC_UP = byPlan(false, true, true, true);
const PRO_UP = byPlan(false, false, true, true);
const BUSINESS = byPlan(false, false, false, true);

const FEATURES: Record<string, Record<SoldPlan, boolean>> = {
  // open in every plan
  quotes: ALL,
  payment_links: ALL,
  balances: ALL,
  booking_page: ALL,
  money_waiting: ALL,
  // owner (330) א, 12 November 2026: the row actions of "כסף שמחכה" (the hidden free plan: off = read only)
  money_waiting_actions: ALL,
  instant_reply: ALL, // SPD-04
  email_sync: ALL, // email and calendar sync
  // WA-02 / WA-03 (owner (750) ב, 14 December 2026, migration whatsapp_inbound): from Basic up, as webhook_intake
  whatsapp_inbox: BASIC_UP,
  // CAP-14 / EML-03 / EML-04 (owner (524) ב, migration inbound_email): inbound email, from Basic up (as whatsapp_inbox)
  email_inbound: BASIC_UP,
  // EML-06 (owner, 21 December 2026, answer (810) ב): open counts of customer emails, basic and up
  email_tracking: BASIC_UP,
  // CHN-03 (owner (529) ב; 18.12: basic and up, migration accountant_access): one free accountant's account
  accountant_access: BASIC_UP,
  // EXP-01 (owner (903) ג, (902) ב; migration expenses); assigned by the owner's answer (967)
  expenses: BASIC_UP,
  // PLB-01 (wave 5, migration stage_checklists); assigned by the owner's answer (967)
  stage_checklists: BASIC_UP,
  // PLB-02 (wave 5, migration call_scripts); assigned by the owner's answer (967)
  call_scripts: BASIC_UP,
  // GOL-05 (wave 5, migration forecast_categories); assigned by the owner's answer (967)
  forecast_categories: PRO_UP,
  // HEB-04 (owner (902) ב, migration hebrew_dates); assigned by the owner's answer (967)
  hebrew_dates: ALL,
  // RET-03 (owner (902) ב, migration nps_surveys); assigned by the owner's answer (967)
  nps_surveys: BASIC_UP,
  // RET-04 (owner (902) ב, migration referral_links); assigned by the owner's answer (967)
  referral_links: BASIC_UP,
  // QUO-21 (migration quote_alternatives; owner question 902): a quote with alternatives; assigned by the owner's answer (967)
  quote_alternatives: BASIC_UP,
  // ORD-07 (migration order_deliveries; owner question 902): delivery notes and tracking; assigned by the owner's answer (967)
  order_delivery: PRO_UP,
  // CMS-01 .. CMS-05 (owner (902) ב, migration commissions); assigned by the owner's answer (967)
  commissions: PRO_UP,
  // TKT-01 .. TKT-06 (owner (902) ב, migrations tickets and ticket_replies_knowledge_base); assigned by the owner's answer (967)
  tickets: PRO_UP,
  knowledge_base: BASIC_UP,
  // CMP-01 / MSG-08 (owner (902) ב, (905) א; migration campaigns); assigned by the owner's answer (967)
  campaigns: BASIC_UP,
  // PTL-02 .. PTL-04 (owner (904) ב, migration customer_portal); assigned by the owner's answer (967)
  customer_portal: PRO_UP,
  // BAL-05 (wave 5, migration group_balance): a company group's combined balance; assigned by the owner's answer (967)
  group_balance: PRO_UP,
  // CAL-16 (migration booking_waitlist_deposits): the booking page's waitlist and deposit; assigned by the owner's answer (967)
  booking_waitlist: BASIC_UP,
  booking_deposits: BASIC_UP,
  // PKG-04 (migration cancellation_policy): a late cancel or a no-show uses an entry or takes a fee; assigned by the owner's answer (967)
  cancellation_policy: BASIC_UP,
  // PKG-05 (migration group_classes): classes with a capacity, a roster, a waitlist and attendance; assigned by the owner's answer (967)
  group_classes: BASIC_UP,
  // CHN-02 (migration agency_reports): the monthly report to a client; owner (1014) ב: pro and up (migration agency_reports_plan)
  agency_reports: PRO_UP,
  // EML-07 (migration shared_inbox): the shared inbox (inbox-<hex>, like info@); basic and up, as email_inbound
  // (owner (999) א, migration shared_inbox_source_plans)
  shared_inbox: BASIC_UP,
  // CAL-17 (migration calendar_resources): rooms and equipment a meeting books; off in every plan until the owner assigns
  // it (owner (902) ב)
  calendar_resources: byPlan(false, false, false, false),
  // FSM-01 / FSM-02 (wave 6, migration field_service): off in every plan until the owner assigns it (owner (902) ב)
  field_service: byPlan(false, false, false, false),
  // ADS-02 .. ADS-06 (owner (527) ב, migration ad_platforms): pro and up
  ad_platforms: PRO_UP,
  goals: ALL, // one goal for the business
  // basic and up
  auto_reassign: BASIC_UP, // SPD-03
  lead_distribution: BASIC_UP, // CAP-08 (owner, 14 October 2026)
  campaign_costs: BASIC_UP, // SEG-03 (owner, 2 November 2026, answer (61) ב: the plans of lead_distribution)
  punch_cards: BASIC_UP, // PKG-01 (owner, 3 November 2026, answer (66) ג: basic and up)
  meta_leads: BASIC_UP, // CAP-11 (owner, 8 November 2026, answer (143) ב: the plans of lead_distribution)
  meeting_reminders: BASIC_UP, // CAL-12 (owner, 9 November 2026, answer (178) ב: the plans of lead_distribution)
  signatures: BASIC_UP, // SGN-01 (owner, 3 November 2026, answer (67) ג: basic and up)
  // SMS (owner (210) ב, 10 November 2026): basic and up; SMS-06 (18 November 2026): the packs are sold in every plan (the free
  // plan too, owner (445) ב, set in the migration), so the
  // flag (the channel offered at all) is on in every sold plan (migration sms_packs)
  sms: ALL,
  // RET-02 (owner, 11 November 2026, answer (273)): a new key, basic and up
  review_requests: BASIC_UP,
  // QUO-18 (owner, 16 November 2026, answer (384) ב): automatic quote reminders to the customer, basic and up
  quote_reminders: BASIC_UP,
  orders: BASIC_UP,
  // owner (641) ב, 7 December 2026: the incoming lead webhook (forms.kind 'webhook'), basic and up; it replaces the old `api`
  // key, removed from the plans (migration public_api)
  webhook_intake: BASIC_UP,
  custom_reports: BASIC_UP,
  // pro and up
  dashboards: PRO_UP,
  goals_per_rep: PRO_UP, // a goal per rep and per team
  custom_roles: PRO_UP,
  // REC-12 (owner, 30 November 2026, answer (587) ב): sharing a record with a member, pro and up
  record_sharing: PRO_UP,
  // API-01 (owner, 26 November 2026, answer (527) ב): API keys and the public API, pro and up
  api_access: PRO_UP,
  view_seats: PRO_UP,
  telephony: PRO_UP,
  custom_objects: PRO_UP,
  remove_built_with: PRO_UP,
  booking_team_pages: PRO_UP,
  // FLD-11 (owner, 26 November 2026, answer (527) ב): validation rules, pro and up
  validation_rules: PRO_UP,
  // FLD-12 (owner, 26 November 2026, answer (527) ב): computed fields, pro and up
  computed_fields: PRO_UP,
  // BRN-01 (owner, 26 November 2026, answer (527) ב with its exception): branches, the business plan only
  branches: BUSINESS,
  // AUT-10..AUT-12 (owner, 30 November 2026, answer (583) ב): chaining, waits and branches in automations, pro and up
  automation_flows: PRO_UP,
  // APR-01 / DSC-02 (owner, 26 November 2026, answer (527) ב; the spec's plan table agrees): approvals, pro and up
  approvals: PRO_UP,
  // SUB-01..05 (owner, 11 November 2026, answer (269) ג): a new key, pro and up
  recurring_billing: PRO_UP,
  // SUB-06..09 (owner (780) א; lead's choice by owner (527) ב: new capabilities from Pro up): automatic charge, pro and up
  recurring_auto_charge: PRO_UP,
  // USR-11 / WAB-03 (owner, 15 November 2026, answer (376) ב): the daily summary email, every plan but the free plan
  daily_digest: ALL,
  // PL-04 (migration customer_prices); assigned by the owner's answer (967)
  customer_prices: PRO_UP,
  // PL-05 (migration bulk_price_update); assigned by the owner's answer (967)
  bulk_price_update: BASIC_UP,
  // DSC-03 (migration coupons); assigned by the owner's answer (967)
  coupons: BASIC_UP,
  // business only
  field_permissions: BUSINESS,
  sso: BUSINESS,
  // owner, 13 October 2026 (second decision): wave 2 capabilities not in the pricing table
  products: ALL,
  price_lists: ALL,
  discounts: ALL,
  documents: ALL,
  payments: ALL,
  collection: ALL,
  consents: ALL,
  segments: ALL,
  business_card: ALL,
  // BIZ-01 (owner, 3 November 2026, answer (70) ב): every plan, its own key
  public_page: ALL,
  // BIZ-05 (owner, 3 November 2026, answer (70) ב): every plan, its own key
  prefill_links: ALL,
  qr_codes: ALL,
  site_widget: ALL,
  retention: ALL,
  granular_permissions: PRO_UP,
  // PRJ-01..PRJ-03 (owner (906) ב, (902) ב; migration projects); assigned by the owner's answer (967)
  projects: PRO_UP,
  // PRJ-04 (owner (906) ב, (902) ב; migration time_entries): its own key; assigned by the owner's answer (967)
  time_tracking: PRO_UP,
};

const PRICES: Record<SoldPlan, Omit<PlanValues, "limits" | "features">> = {
  personal: { price_monthly_agorot: 7900, price_annual_agorot: 6900, price_unit: "org", availability: "available", position: 1 },
  basic: { price_monthly_agorot: 8900, price_annual_agorot: 7900, price_unit: "seat", availability: "available", position: 2 },
  pro: { price_monthly_agorot: 13900, price_annual_agorot: 11900, price_unit: "seat", availability: "available", position: 3 },
  business: { price_monthly_agorot: 21900, price_annual_agorot: 18900, price_unit: "seat", availability: "coming_soon", position: 4 },
};

function column<T>(table: Record<string, Record<SoldPlan, T>>, plan: SoldPlan): Record<string, T> {
  return Object.fromEntries(Object.entries(table).map(([key, values]) => [key, values[plan]]));
}

/** Prices, state, limits and flags of every sold plan (the seed of migration plan_pricing). */
export const PLAN_VALUES: Record<SoldPlan, PlanValues> = Object.fromEntries(
  SOLD_PLANS.map((plan) => [plan, { ...PRICES[plan], limits: column(LIMITS, plan), features: column(FEATURES, plan) }]),
) as Record<SoldPlan, PlanValues>;

export const PLAN_LIMIT_KEYS = Object.keys(LIMITS);
export const PLAN_FEATURE_KEYS = Object.keys(FEATURES);

// Keys added since wave 2 (migrations wave2_plan_keys and plan_pricing), and the two AI
// quotas. A plan that does not hold one (a plan added later in the admin panel) gets
// the most restrictive value: the flag off, the quota 0. Other older keys keep their
// old meaning when missing (a flag off, a limit unlimited).
const WAVE2_FEATURE_LIST = [
  "products", "price_lists", "discounts", "quotes", "orders", "documents", "payments", "balances", "collection",
  "money_waiting", "consents", "segments", "goals", "granular_permissions", "booking_page", "business_card", "qr_codes",
  "site_widget", "retention", "remove_built_with", "payment_links", "instant_reply", "auto_reassign", "dashboards",
  "goals_per_rep", "booking_team_pages",
  // CAP-08 (migration lead_distribution_plan)
  "lead_distribution",
  // SEG-03 (migration campaign_costs_plan)
  "campaign_costs",
  // PKG-01 (migration punch_cards_plan)
  "punch_cards",
  // CAP-11 (migration meta_leads_plan)
  "meta_leads",
  // CAL-12 (migration meeting_customer_reminders)
  "meeting_reminders",
  // SGN-01 (migration document_templates)
  "signatures",
  // SMS-02 (migration sms_b_send)
  "sms",
  // RET-02 (migration review_requests)
  "review_requests",
  // BIZ-01 (migration business_page)
  "public_page",
  // owner (330) א (migration free_plan_quotes)
  "money_waiting_actions",
  // SUB-01 (migration recurring_billing)
  "recurring_billing",
  // BIZ-05 (migration prefill_forms)
  "prefill_links",
  // USR-11 / WAB-03 (migration daily_digest)
  "daily_digest",
  // QUO-18 (migration quote_reminders)
  "quote_reminders",
  // FLD-11 (migration validation_rules)
  "validation_rules",
  // FLD-12 (migration computed_fields)
  "computed_fields",
  // BRN-01 (migration branches)
  "branches",
  // AUT-12 (migration automation_chaining)
  "automation_flows",
  // APR-01 (migration approvals)
  "approvals",
  // REC-12 (migration record_shares)
  "record_sharing",
  // API-01 (migration api_keys)
  "api_access",
  // owner (641) ב (migration public_api)
  "webhook_intake",
  // WA-02 / WA-03 (owner (750) א, migration whatsapp_inbound): an older key of the 13 October pricing given the fallback
  "whatsapp_inbox",
  // CAP-14 / EML-03 / EML-04 (migration inbound_email)
  "email_inbound",
  // ADS-02 .. ADS-06 (migration ad_platforms)
  "ad_platforms",
  // SUB-06 (migration recurring_auto_charge)
  "recurring_auto_charge",
  // EML-06, owner (810) ב (migration email_tracking_plan)
  "email_tracking",
  // CHN-03 (migration accountant_access)
  "accountant_access",
  // EXP-01 (migration expenses)
  "expenses",
  // PL-04 (migration customer_prices)
  "customer_prices",
  // PL-05 (migration bulk_price_update)
  "bulk_price_update",
  // DSC-03 (migration coupons)
  "coupons",
  // PLB-01 (migration stage_checklists)
  "stage_checklists",
  // PLB-02 (migration call_scripts)
  "call_scripts",
  // GOL-05 (migration forecast_categories)
  "forecast_categories",
  // HEB-04 (migration hebrew_dates)
  "hebrew_dates",
  // RET-03 (migration nps_surveys)
  "nps_surveys",
  // RET-04 (migration referral_links)
  "referral_links",
  // QUO-21 (migration quote_alternatives)
  "quote_alternatives",
  // ORD-07 (migration order_deliveries)
  "order_delivery",
  // CMS-01 .. CMS-05 (migration commissions)
  "commissions",
  // PRJ-01 (migration projects)
  "projects",
  // PRJ-04 (migration time_entries)
  "time_tracking",
  // TKT-01 (migration tickets)
  "tickets",
  // TKT-04 (migration ticket_replies_knowledge_base)
  "knowledge_base",
  // CMP-01 (migration campaigns)
  "campaigns",
  // PTL-02 .. PTL-04 (migration customer_portal)
  "customer_portal",
  // BAL-05 (migration group_balance)
  "group_balance",
  // CAL-16 (migration booking_waitlist_deposits)
  "booking_waitlist",
  "booking_deposits",
  // PKG-04 (migration cancellation_policy)
  "cancellation_policy",
  // PKG-05 (migration group_classes)
  "group_classes",
  // CHN-02 (migration agency_reports)
  "agency_reports",
  // EML-07 (migration shared_inbox)
  "shared_inbox",
  // FLD-13 (migration custom_objects)
  "custom_objects",
  // CAL-17 (migration calendar_resources)
  "calendar_resources",
  // FSM-01 / FSM-02 (migration field_service)
  "field_service",
] as const;
const WAVE2_LIMIT_LIST = [
  "max_products", "max_price_lists", "max_quote_templates", "max_booking_pages", "max_booking_pages_per_user",
  "max_segments", "max_qr_codes", "max_pdf_per_month", "max_customer_emails_per_month", "max_customer_emails_per_day",
  "max_custom_reports", "max_custom_objects", "max_teams", "max_whatsapp_numbers", "view_seats_per_paid_seat",
  "max_site_widgets", "max_business_cards_per_user", "max_booking_team_pages",
  // older keys, given the restrictive fallback too (migration plan_review_fixes) so the
  // database and orgAllowance agree: a missing AI quota is 0, not unlimited
  "ai_credits_per_month", "ai_credits_per_user_per_month",
  // SGN-01 (migration document_templates)
  "max_signatures_per_month",
  // SMS-02 (migration sms_b_send)
  "max_sms_per_month",
  // owner (331) א (migration free_plan_quotes)
  "max_quotes_per_month",
  // API-03 (migration public_api)
  "max_api_requests_per_minute",
  "max_api_requests_per_day",
] as const;

export type Wave2FeatureKey = (typeof WAVE2_FEATURE_LIST)[number];
export type Wave2LimitKey = (typeof WAVE2_LIMIT_LIST)[number];
export const WAVE2_FEATURE_KEYS: readonly Wave2FeatureKey[] = WAVE2_FEATURE_LIST;
export const WAVE2_LIMIT_KEYS: readonly Wave2LimitKey[] = WAVE2_LIMIT_LIST;

/** app.plan_key_defaults(): the value of a wave 2 key a plan does not hold. */
export const PLAN_KEY_FALLBACK = {
  features: Object.fromEntries(WAVE2_FEATURE_LIST.map((key) => [key, false])) as Record<Wave2FeatureKey, boolean>,
  limits: Object.fromEntries(WAVE2_LIMIT_LIST.map((key) => [key, 0])) as Record<Wave2LimitKey, number>,
};

/**
 * The flag that hides the "נבנה ב-Mexuz" line on customer-facing pages. A business in
 * its trial keeps the line whatever its plan says; an override decides alone
 * (app.show_built_with, migration plan_trial_built_with).
 */
export const REMOVE_BUILT_WITH: Wave2FeatureKey = "remove_built_with";

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/**
 * The effective flag, as app.org_has_feature() decides it: the organization's
 * override, else the plan's value, else (a wave 2 key the plan does not hold) the
 * fallback; anything but true is off.
 */
export function effectiveFeature(key: string, planFeatures: unknown, overrides: unknown): boolean {
  const own = asObject(overrides);
  if (key in own) return own[key] === true;
  const plan = asObject(planFeatures);
  if (key in plan) return plan[key] === true;
  return (PLAN_KEY_FALLBACK.features as JsonObject)[key] === true;
}

/**
 * The effective limits, as app.org_limit() decides them: the fallback, then the
 * plan's keys, then the overrides (a present key wins, null = unlimited).
 */
export function effectiveLimits(planLimits: unknown, overrides: unknown): JsonObject {
  return { ...PLAN_KEY_FALLBACK.limits, ...asObject(planLimits), ...asObject(overrides) };
}

/**
 * The paid seats a per-seat quota counts (= app.paid_seat_count): the full seats bought in the
 * subscription (subscriptions.seats), else, while none are bought (a trial), the active full seats.
 */
export function paidSeatCount(purchasedSeats: number | null, activeFullSeats: number): number {
  return purchasedSeats ?? activeFullSeats;
}

/**
 * A business's allowance for a quota that has a business-wide key and/or a per-user
 * key (see the rule at the top): business-wide + per user x paid seats. null when
 * either part is null (no cap). A missing part counts as 0.
 */
export function orgAllowance(limits: JsonObject, orgKey: string | null, perUserKey: string | null, paidSeats: number): number | null {
  const part = (key: string | null) => (key === null || !(key in limits) ? 0 : limits[key]);
  const org = part(orgKey);
  const perUser = part(perUserKey);
  if (org === null || perUser === null) return null;
  return Number(org) + Number(perUser) * Math.max(0, paidSeats);
}
