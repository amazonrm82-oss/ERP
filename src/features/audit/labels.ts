// Hebrew names for what the audit log records.

import { GOAL_METRICS, GOAL_PERIOD_LABELS, GOAL_SCOPE_LABELS } from "@/features/goals/metrics";
import { MESSAGE_TYPE_LABELS, TEMPLATE_CHANNEL_LABELS } from "@/features/message-templates/templates";

export const ENTITY_LABELS: Record<string, string> = {
  leads: "ליד",
  // CNS-05
  import_jobs: "ייבוא",
  // CNS-06
  consent_blocklist: "רשימת חסימה לדיוור",
  contacts: "איש קשר",
  companies: "חברה",
  deals: "עסקה",
  tasks: "משימה",
  // CAL-01
  meetings: "פגישה",
  meeting_participants: "משתתף בפגישה",
  files: "קובץ",
  // REC-05: a note, call or meeting edited or deleted in a record's timeline
  activities: "רשומה בציר הזמן",
  organizations: "פרטי העסק",
  memberships: "משתמש",
  invitations: "הזמנה",
  teams: "צוות",
  team_members: "חברות בצוות",
  pipelines: "תהליך מכירה",
  stages: "שלב",
  field_definitions: "שדה מותאם",
  // LEAD-06
  conversion_field_maps: "העברת שדה בהמרת ליד",
  // LEAD-03
  disqualify_reasons: "סיבה לליד לא רלוונטי",
  deal_loss_reasons: "סיבת הפסד",
  // CON-03 follow-up
  deal_contact_roles: "תפקיד בעסקה",
  activity_types: "סוג פעילות ומשימה",
  // CON-06
  contact_relation_types: "סוג קשר בין אנשי קשר",
  // CAL-08
  meeting_types: "סוג פגישה",
  // CAL-17
  calendar_resources: "חדר או ציוד",
  meeting_resources: "שריון חדר או ציוד לפגישה",
  // CAL-10
  booking_pages: "דף קביעת תור",
  booking_team_optouts: "יציאה מדפי קביעת תור של צוותים",
  // CAL-16
  booking_waitlist_entries: "בקשה ברשימת ההמתנה",
  // PKG-04
  cancellation_policies: "מדיניות ביטול",
  meeting_policy_events: "פעולה של מדיניות הביטול",
  // PKG-05
  class_enrollments: "הרשמה לשיעור",
  segments: "סגמנט",
  // CMP-01
  campaigns: "קמפיין",
  sequences: "רצף",
  // SEG-03
  campaign_costs: "עלות קמפיין",
  ad_platform_settings: "הגדרות פלטפורמות פרסום",
  ad_event_mappings: "מיפוי אירוע פרסום",
  // LIB-01
  library_categories: "קטגוריה בספריית התוכן",
  // EXP-01..03
  expense_categories: "קטגוריית הוצאה",
  expenses: "הוצאה",
  accountant_month: "קובץ חודשי לרואה החשבון",
  library_items: "פריט בספריית התוכן",
  business_cards: "כרטיס ביקור",
  business_pages: "דף העסק",
  // BIZ-03
  qr_codes: "קוד QR",
  // SPD-07
  site_widgets: "כפתור באתר",
  // CMP-06
  landing_pages: "דף נחיתה",
  // INT-02 / CAP-11
  integrations: "חיבור לספק",
  meta_lead_forms: "טופס לידים של פייסבוק",
  checklist_templates: "תבנית רשימת תיוג",
  // PLB-01, PLB-02
  stage_checklist_items: "פריט ברשימת התיוג של שלב",
  call_scripts: "תסריט שיחה",
  // WA-01
  whatsapp_templates: "תבנית WhatsApp",
  whatsapp_cloud_templates: "תבנית WhatsApp לשליחה מהמספר",
  // MSG-02
  message_templates: "תבנית הודעה",
  document_templates: "תבנית מסמך",
  // FLD-11
  validation_rules: "כלל אימות",
  // BRN-01
  branches: "סניף",
  member_default_branches: "סניף ברירת מחדל",
  // PRJ-01..PRJ-04
  project_stages: "שלב פרויקט",
  project_templates: "תבנית פרויקט",
  projects: "פרויקט",
  // FLD-13
  custom_object_types: "סוג אובייקט מותאם",
  custom_object_records: "רשומת אובייקט מותאם",
  assets: "נכס מותקן",
  service_calls: "קריאת שירות",
  service_call_types: "סוג קריאת שירות",
  time_entries: "רישום שעות",
  member_hourly_rates: "תעריף שעתי לעובד",
  // PRM-03
  custom_roles: "תפקיד מותאם",
  // PRM-04
  pipeline_access: "הרשאה לתהליך מכירה",
  // REC-12
  record_shares: "שיתוף רשומה",
  // MSG-07
  conversation_states: "שיחה",
  // CHN-03
  accountant_access: "חשבון רואה חשבון",
  // RET-03
  nps_settings: "הגדרות סקר המלצה",
  nps_responses: "ציון סקר המלצה",
  // RET-04
  referral_links: "קישור הפניה",
  // CMS-01 .. CMS-04
  commission_plans: "תוכנית עמלה",
  commission_plan_rules: "תעריף עמלה למוצר",
  commission_plan_members: "שיוך לתוכנית עמלה",
  commission_splits: "חלוקת עמלה",
  commission_statements: "דף עמלות",
  // API-01
  api_keys: "מפתח API",
  webhooks: "Webhook",
  // APR-01 / APR-02
  approval_rules: "כלל אישור",
  approval_requests: "בקשת אישור",
  // TKT-01 .. TKT-04
  tickets: "פניית שירות",
  ticket_categories: "קטגוריית פניות",
  ticket_targets: "יעד זמן לפניות",
  ticket_canned_replies: "תגובה מוכנה",
  kb_categories: "קטגוריית מאגר ידע",
  kb_articles: "מאמר במאגר הידע",
  // BIZ-05
  prefill_forms: "טופס השלמת פרטים",
  // GOL-01
  goals: "יעד",
  // CON-02
  record_type_options: "סוג איש קשר או חברה",
  subscriptions: "מנוי",
  support_access_grants: "גישת תמיכה",
  automations: "אוטומציה",
  forms: "טופס",
  org_calendar_settings: "שעות וימי מנוחה",
  // CAP-09
  member_leaves: "חופשה של משתמש",
  profiles: "פרופיל משתמש",
  // TAX-01, TAX-02
  org_document_settings: "מע\"מ ופרטים למסמכים",
  // TAX-02 follow-up (the account number is stored masked)
  org_bank_details: "פרטי הבנק של העסק",
  // PRD-04
  product_categories: "קטגוריית מוצרים",
  product_units: "יחידת מידה",
  // PRD-01
  products: "מוצר",
  // PRD-06
  product_costs: "עלות של מוצר",
  // PRD-06 follow-up
  deal_line_costs: "עלות של שורה בעסקה",
  // PL-01
  price_lists: "מחירון",
  // PL-02
  price_list_lines: "מחיר במחירון",
  customer_prices: "מחיר מיוחד ללקוח",
  coupons: "קופון",
  // PRD-09
  product_bundle_items: "רכיב בחבילה",
  // DLI-01
  deal_lines: "שורת מוצר בעסקה",
  // QUO-01, QUO-02
  quotes: "הצעת מחיר",
  quote_lines: "שורה בהצעת מחיר",
  // GAP-09
  quote_payment_steps: "תשלום בלוח התשלומים של הצעה",
  // SGN-02
  signature_documents: "מסמך לחתימה",
  // ORD-01
  orders: "הזמנה",
  order_lines: "שורה בהזמנה",
  order_payment_steps: "תשלום בלוח התשלומים של הזמנה",
  // ORD-07
  order_deliveries: "משלוח של הזמנה",
  order_delivery_lines: "פריט במשלוח של הזמנה",
  accounting_documents: "מסמך חשבונאי",
  // ADS-06
  ad_report_links: "קישור לדוח איכות הלידים",
  agency_reports: "דוח חודשי ללקוח",
  // DOC-02
  accounting_document_lines: "שורה במסמך חשבונאי",
  payments: "תשלום",
  // PAY-02
  payment_allocations: "שיוך תשלום למסמך",
  // PAY-08
  payment_refunds: "החזר תשלום",
  payment_links: "קישור תשלום",
  // GAP-12
  opening_credit_allocations: "קיזוז יתרת פתיחה",
  customer_holds: "סימון לא למכור עד הסדרת חוב",
  // PKG-01, PKG-02
  punch_cards: "כרטיסייה",
  punch_card_uses: "כניסה בכרטיסייה",
  // COL-03
  payment_promises: "הבטחת תשלום",
  // SUB-01..05
  recurring_billings: "חיוב חוזר",
  recurring_billing_lines: "שורת חיוב חוזר",
  recurring_billing_cycles: "מחזור חיוב",
  recurring_charge_methods: "חיוב אוטומטי של חיוב חוזר",
  recurring_charges: "חיוב אוטומטי",
  // QUO-04
  quote_templates: "תבנית הצעת מחיר",
  quote_template_lines: "שורה בתבנית הצעת מחיר",
  // QUO-05
  quote_designs: "עיצוב הצעת מחיר",
  // FLD-10
  org_terms: "מונחים",
  // LEAD-08
  org_modules: "מודולים",
  // CON-11
  customer_status_settings: "סטטוס לקוח",
  punch_card_alert_settings: "התראות כרטיסייה",
  // MNY-04
  anomaly_alert_settings: "התראות חריגה",
  invoice_provider_settings: "ספק החשבוניות",
  // DOC-11: a document of the provider waiting to be assigned
  invoice_document_inbox: "מסמך מהספק לשיוך",
  // RPT-03
  report_schedules: "דוח מתוזמן",
  // RPT-04 / RPT-05
  custom_reports: "דוח מותאם",
  dashboards: "דשבורד",
  dashboard_widgets: "דוח בדשבורד",
  report_schedule_recipients: "נמען של דוח מתוזמן",
  // RET-02
  review_request_settings: "בקשת ביקורת",
  // HEB-09
  org_sending_pauses: "עצירת שליחה ללקוחות",
  org_sign_in_hours: "שעות כניסה",
  org_message_settings: "שעות ותקרות שליחה",
  // PRK-06
  org_privacy_settings: "אחראי פרטיות",
  // AI-01
  ai_settings: "הגדרות AI",
  // PRK-02
  privacy_requests: "בקשת פרטיות",
  // DQL-01
  completeness_settings: "שדות חשובים",
  // FLD-08
  card_layouts: "תצוגת כרטיס",
  // CAP-10
  lead_response_settings: "יעד זמן תגובה",
  // QUO-03
  number_sequences: "מספור הצעות והזמנות",
  // LEAD-05
  lead_score_rules: "כלל ציון ליד",
  // CAP-08
  lead_distribution_settings: "חלוקת לידים",
  lead_routing_rules: "כלל חלוקת לידים",
  // PRM-01 (entity_id is the user)
  member_permissions: "הרשאות נוספות של משתמש",
  reports: "דוח",
  full_export: "כל נתוני העסק",
  // RVW-50: PRV-03 writes its one entry with entity_type 'person_erase' (no record id: the records are gone)
  person_erase: "אדם שנמחק",
  // PRV-01: the policy itself (no record id)
  lead_retention: "מדיניות שמירה",
};

export const ACTION_LABELS: Record<string, string> = {
  insert: "יצירה",
  update: "עדכון",
  delete: "מחיקה לצמיתות",
  trash: "העברה לסל המחזור",
  restore: "שחזור מסל המחזור",
  support_open: "כניסת צוות התמיכה (צפייה)",
  mfa_recovery: "כניסה עם קוד גיבוי (אפליקציית האימות הוסרה)",
  mfa_reset: "איפוס אימות דו-שלבי",
  erase: "מחיקת פרטים מהיומן (בקשת פרטיות)",
  // owner (594) ג: a lead's company with a price list set by the public form or an import (021424)
  company_price_list: "שיוך לחברה עם מחירון (מטופס או מייבוא)",
  export: "ייצוא",
  // CHN-03: the accountant read a list, or exported one
  accountant_view: "צפייה של רואה החשבון",
  // CMS-04
  commission_approve: "אישור דף עמלות",
  accountant_export: "ייצוא של רואה החשבון",
  // PRV-02: everything about one person, in one file
  person_export: "ייצוא כל המידע על האדם",
  // CNS-05: the importer's declaration of where a file's marketing consents came from
  import_consent: "ייבוא הסכמות לדיוור (הצהרה על המקור)",
  // CNS-05 undo: the consents an undone import recorded were cancelled (counts only)
  import_consent_undo: "ביטול הסכמות לדיוור של ייבוא שבוטל",
  // CNS-06: counts, channel and codes only (never an address)
  consent_blocklist_add: "הוספה לרשימת החסימה לדיוור",
  sms_sender_verified: "אימות מספר השולח ב-SMS",
  consent_blocklist_remove: "הסרה מרשימת החסימה לדיוור",
  do_not_call_mark: "סימון הטלפון \"אל תתקשר\"",
  do_not_call_unmark: "הסרת סימון \"אל תתקשר\" מהטלפון",
  // QUO-03: an owner or admin moved the next number of a series forward
  number_jump: "קפיצה קדימה במספור",
  // FLD-09: a deleted pipeline took the conditions based on it (app.pipeline_conditions_cleanup)
  conditions_removed: "הסרת תנאים של שדות",
  // RVW-25 / HEB-08: an employee picked their own deputy for a leave (app.member_leaves_deputy_notice)
  deputy_chosen: "בחירת ממלא מקום על ידי העובד",
  // RVW-50: PRV-03, and the customer links of quotes (QUO-08) and orders (ORD-05); the details are in the entry's note
  person_erase: "מחיקת אדם מכל מקום (בקשת פרטיות)",
  quote_link: "קישור ללקוח להצעה",
  // owner (1132) ב: a merge replaced the customer a quote was sent for (app.merge_quote_sent_customers; ids only)
  customer_merged: "הלקוח של ההצעה הוחלף במיזוג",
  order_link: "קישור ללקוח להזמנה",
  // SGN-02: a document for signature sent, given a new link or cancelled (ids and codes only; never the token or the text)
  signature_document: "מסמך לחתימה",
  signature_validity: "תוקף מסמך חתום",
  // SGN-07: the customer signed a document or accepted a quote on the rep's device (ids and codes only)
  in_person_signature: "חתימה במקום",
  // (290) ב: the customer declined a quote on the rep's device
  in_person_decline: "דחייה במקום",
  // BAL-04: the customer's statement link on a contact or company (created / revoked; never the token)
  statement_link: "קישור לדף חשבון",
  portal_link: "קישור לאזור אישי",
  project_status_link: "קישור לעדכון פרויקט",
  document_link: "קישור ללקוח למסמך",
  // ADS-06: a shared snapshot of the lead quality report (created / revoked; never the token)
  ad_report_link: "קישור לדוח איכות הלידים",
  agency_report: "דוח חודשי ללקוח",
  // LIB-02: a library item sent to the record by a tracked link (created / revoked; never the token)
  library_link: "קישור לפריט מהספרייה",
  // BIZ-05: a prefill form sent to the record by a personal link (created / revoked; never the token)
  prefill_link: "קישור לטופס השלמת פרטים",
  consent_link: "קישור להעדפות דיוור",
  // PRK-02: the business's public privacy-request link (created / revoked; never the token)
  privacy_request_link: "קישור לבקשות פרטיות",
  business_page_link: "קישור לדף העסק",
  landing_page_link: "קישור לדף נחיתה",
  // CAP-14: the intake address switched on, off or replaced (never the address itself)
  email_intake_address: "כתובת אימייל לקליטת לידים",
  shared_inbox: "תיבה משותפת",
  // TKT-05: the closed ticket's satisfaction survey switched on or off
  ticket_survey: "סקר שביעות רצון בסגירת פנייה",
  // PRV-01: turning the retention policy on, off or changing its months; "keep" on one lead; the count the policy erased
  retention_policy: "מדיניות שמירה",
  retention_keep: "השארה ברשימת מדיניות השמירה",
  retention_purge: "מחיקה לפי מדיניות השמירה",
  // RET-01 (64) ג: a dormant rule run once on the customers already dormant when it was switched on (the counts)
  dormant_backfill: "הרצת כלל לקוח רדום על לקוחות רדומים קיימים",
  // owner (815) ב: the values an AI step wrote into a field marked sensitive were cleared (the count only)
  ai_values_cleared: "ניקוי ערכי AI",
  // MSG-05 (135) ב: the marketing messages waiting for the cap were cancelled (the channel and the count)
  messages_cancelled: "ביטול הודעות שיווק שחיכו לתקרה",
  // PRV-01: one lead's details erased from the log by the policy (app.lead_retention_erase renames the core's 'erase' row)
  retention: "נמחק לפי מדיניות השמירה",
  // QUO-06 follow-up (answer 1 (ג)): the server made a quote PDF kept without a fingerprint again, once (sizes only)
  pdf_remake: "יצירה מחדש של קובץ PDF של הצעה",
  // EML-02 (198) ב: the files an email from the record card carried (ids and names; the details are in the entry's note)
  email_attachments: "קבצים שצורפו לאימייל",
  // EML-06: a scheduled card email cancelled before it went (public.record_email_cancel)
  email_cancelled: "אימייל מתוזמן בוטל",
  // ADM-03: a request to delete the business, its confirmation by the emailed link, or its cancellation
  org_deletion: "מחיקת העסק",
  // LNK-07: an owner or admin asked the payment provider to refund part or all of a link's payment (the amount only)
  refund_request: "בקשת החזר דרך ספק הסליקה",
  // LNK-07 review (4): an unclear provider refund closed after checking at the provider (the outcome and the amount)
  refund_request_close: "סגירת בקשת החזר אחרי בדיקה אצל ספק הסליקה",
  // DOC-11 (owner (475) א): a document of the provider removed from the "to assign" list, with its reason
  invoice_document_dismiss: "הסרת מסמך מהספק מרשימת השיוך",
  // BIL-02..BIL-06: the owner's billing of the business with Mexuz (ids, plan, seats, cycle and amounts; never a card detail)
  billing_change: "שינוי חבילה ותשלום",
  billing_schedule: "שינוי חבילה למחזור הבא",
  billing_schedule_cancel: "ביטול שינוי חבילה מתוכנן",
  billing_method: "בקשה לאמצעי תשלום",
  billing_method_saved: "אמצעי תשלום נשמר",
  // BIL-10 (owner (494) ב): the owner cancels the subscription at the end of the paid period, or withdraws the cancel
  billing_cancel: "ביטול המנוי בסוף התקופה",
  billing_cancel_withdraw: "חזרה מביטול המנוי",
  // SMS-04 / BIL-13 (owner (510) א): the owner bought an SMS pack (the pack and the amount; never a card detail)
  billing_sms_pack: "רכישת חבילת SMS",
  // WA-06 (owner (751) א): the owner loaded the WhatsApp wallet (the amount; never a card detail)
  billing_whatsapp_pack: "טעינת ארנק WhatsApp",
  // BIL-13 (owner (822) א): the owner bought an AI credit pack (the credits and the amount; never a card detail)
  billing_ai_pack: "רכישת חבילת קרדיטי AI",
  // BIL-13 storage add-ons (021632): the owner chose, changed or removed a storage add-on (sizes and price only)
  billing_storage_addon: "שינוי תוספת אחסון",
};

export const LOGIN_ACTION_LABELS: Record<string, string> = {
  login: "כניסה",
  logout: "יציאה",
  user_recovery_requested: "בקשה לאיפוס סיסמה",
  user_updated_password: "שינוי סיסמה",
  user_modified: "שינוי בחשבון",
  token_revoked: "ניתוק חיבור",
};

// fields that are noise in a change list
export const HIDDEN_FIELDS = new Set(["id", "organization_id", "created_at", "created_by", "custom_fields", "tag_ids", "import_job_id",
  // DEAL-03: the reason's name is logged as lost_reason in the same change
  "lost_reason_id",
  // SEG-02: the latest inquiry's UTM and time are technical; its source and campaign are listed (FIELD_LABELS)
  "last_utm", "last_source_at",
  // CAL-12: a technical stamp beside the start or status change it marks
  "person_scheduled_at"]);

export const FIELD_LABELS: Record<string, string> = {
  // ADS-02..ADS-05
  conversions_on: "שליחת אירועי המרה",
  spend_on: "משיכת הוצאות פרסום",
  trigger_kind: "מתי נשלח",
  event_name: "שם האירוע",
  platform: "פלטפורמה",
  // MSG-02 (owner (90) ג: a template's type change is recorded and shown)
  message_type: "סוג ההודעה",
  channel: "ערוץ",
  subject: "נושא",
  // COL-03
  promised_date: "התאריך שהלקוח התחייב אליו",
  // LNK-07 (refund_request)
  request_id: "מספר הבקשה",
  // QUO-06 follow-up (pdf_remake)
  old_size: "גודל קודם (בתים)",
  new_size: "גודל חדש (בתים)",
  // PRV-02 (person_export)
  file_count: "קבצים",
  // ORD-01
  delivery_date: "מועד אספקה",
  delivery_contact_id: "איש קשר לאספקה",
  order_date: "תאריך ההזמנה",
  original_order_id: "הזמנה מקורית",
  // QUO-03 jump forward
  next_number: "המספר הבא",
  // FLD-09: a custom field's show / require condition, and the mark a deleted pipeline leaves
  condition: "תנאי",
  condition_removed_at: "התנאי הוסר (תהליך המכירה נמחק)",
  prefix: "קידומת",
  start_number: "מספר התחלתי",
  // PRM-01
  permissions: "הרשאות נוספות",
  // CAP-09
  working_hours: "שעות עבודה",
  // CAP-10
  target_minutes: "יעד בדקות",
  breach_action: "פעולה בחריגה",
  // CON-11
  dormant_months: "חודשים עד לקוח רדום",
  former_months: "חודשים עד לקוח לשעבר",
  // PRK-06
  privacy_officer_id: "אחראי פרטיות",
  // BRN-01
  branch_id: "סניף",
  contact_user_id: "אחראי על הסניף",
  // PRK-01
  privacy_class: "סימון מידע אישי",
  // CAP-08
  method: "שיטת חלוקה",
  weights: "משקלים",
  product_id: "מוצר",
  position: "מיקום ברשימה",
  locale: "שפה",
  preferred_locale: "שפה מועדפת",
  field_key: "שדה",
  field_value: "ערך בשדה",
  starts_on: "מתאריך",
  ends_on: "עד תאריך",
  // HEB-08
  deputy_id: "ממלא מקום",
  // LEAD-05: the rule's parts (the lead's score is never in the audit log)
  points: "נקודות",
  op: "תנאי",
  field: "שדה",
  value: "ערך",
  full_name: "שם",
  first_name: "שם פרטי",
  last_name: "שם משפחה",
  name: "שם",
  phone: "טלפון",
  email: "אימייל",
  company_name: "חברה",
  job_title: "תפקיד",
  status_id: "סטטוס",
  source_id: "מקור",
  // SEG-02: the latest automatic inquiry (form, card, widget, booking page)
  last_source_id: "מקור אחרון",
  last_campaign: "קמפיין אחרון",
  owner_id: "אחראי",
  // MSG-07: the conversation's assignee
  assigned_to: "נציג",
  team_id: "צוות",
  stage_id: "שלב",
  // GOL-05
  forecast_category: "קטגוריית תחזית",
  // PLB-01
  label: "תיאור",
  is_required: "חובה",
  pipeline_id: "תהליך מכירה",
  amount_agorot: "סכום",
  status: "מצב",
  deleted_at: "סל המחזור",
  title: "כותרת",
  due_at: "תאריך יעד",
  role: "תפקיד",
  record_visibility: "מי רואה רשומות",
  require_mfa: "חובת אימות דו-שלבי",
  setup_step: "שלב באשף ההקמה",
  setup_checklist_hidden_at: "רשימת ההקמה הוסתרה",
  expected_close_date: "תאריך סגירה צפוי",
  lost_reason: "סיבת הפסד",
  competitor: "מתחרה",
  // DEAL-07: recurring revenue
  billing_kind: "סוג עסקה",
  recurring_amount_agorot: "סכום חוזר",
  recurring_start_date: "תאריך התחלה",
  renewal_date: "תאריך חידוש",
  amount_auto: "שווי מחושב",
  // DLI-03: the deal value from its product lines
  amount_source: "מקור השווי",
  recurring_amount_auto: "סכום חוזר לפי שורות המוצר",
  // GOL-01: a goal
  target: "יעד",
  metric: "מדד",
  period: "תקופה",
  period_start: "תחילת התקופה",
  scope: "יעד של",
  message: "הודעה",
  campaign: "קמפיין",
  // SEG-03: a campaign cost's month and note
  month: "חודש",
  note: "הערה",
  // LEAD-01: budget and the UTM values of a lead (a utm change is listed key by key)
  budget_agorot: "תקציב",
  utm: "פרמטרי UTM",
  "utm.utm_source": "UTM: מקור",
  "utm.utm_medium": "UTM: ערוץ",
  "utm.utm_campaign": "UTM: קמפיין",
  "utm.utm_term": "UTM: מילת חיפוש",
  "utm.utm_content": "UTM: מודעה",
  "utm.extra": "פרמטרי קמפיין נוספים",
  converted_at: "הומר",
  converted_contact_id: "איש קשר מההמרה",
  converted_company_id: "חברה מההמרה",
  converted_deal_id: "עסקה מההמרה",
  contact_id: "איש קשר",
  // RET-03
  score: "ציון",
  responded_on: "תאריך הציון",
  interval_months: "לשאול שוב כל (חודשים)",
  enabled: "פעיל",
  // RET-04
  code: "קוד",
  form_id: "טופס",
  revoked_by: "בוטל על ידי",
  company_id: "חברה",
  deal_id: "עסקה",
  lead_id: "ליד",
  probability: "סיכוי",
  color: "צבע",
  rot_days: "ימים מרביים בשלב",
  // DEAL-05
  required_fields: "שדות חובה לכניסה לשלב",
  snoozed_until: "נדחתה עד",
  closed_at: "נסגרה",
  completed_at: "הושלמה",
  is_available: "זמין ללידים",
  revoked_at: "בוטלה",
  expires_at: "בתוקף עד",
  website: "אתר",
  // CON-09
  company_matched_domain: "שויך לחברה לפי דומיין האימייל",
  company_match_kind: "אופן השיוך לפי דומיין",
  contact_domain_off: "דומיין לפי אנשי הקשר כבוי",
  city: "עיר",
  tax_id: "ח.פ. / מספר רישום",
  country: "מדינת הרישום",
  type_id: "סוג",
  birth_date: "יום הולדת",
  disqualify_reason: "סיבת פסילה",
  first_contacted_at: "מגע ראשון",
  last_contacted_at: "מגע אחרון",
  body: "טקסט",
  occurred_at: "מועד",
  metadata: "פרטים נוספים",
  description: "תיאור",
  // CAL-01: meetings and their participants
  meeting_type: "אופן הפגישה",
  // CAL-08: the business's meeting type, and the type's own fields
  meeting_type_id: "סוג פגישה",
  // CAL-09
  series_id: "סדרת פגישות",
  series_index: "מספר בסדרה",
  meeting_format: "אופן הפגישה",
  buffer_before_minutes: "מרווח לפני (דקות)",
  buffer_after_minutes: "מרווח אחרי (דקות)",
  // GAP-07
  is_block: "זמן חסום",
  // CAL-16
  deposit_link_id: "קישור לתשלום המקדמה",
  waitlist_enabled: "רשימת המתנה",
  deposit_agorot: "מקדמה",
  deposit_cancel_hours: "ביטול תור כשהמקדמה לא שולמה (שעות)",
  wanted_on: "היום המבוקש",
  closed_by: "נסגר על ידי",
  page_id: "דף קביעת תור",
  // PKG-04
  late_hours: "ביטול מאוחר (שעות לפני)",
  late_cancel_action: "בביטול מאוחר",
  no_show_action: "באי-הגעה",
  fee_agorot: "דמי ביטול",
  action: "פעולה",
  punch_card_use_id: "כניסה מכרטיסייה",
  deposit_kept: "המקדמה נשארה כדמי ביטול",
  task_id: "משימה",
  waived_at: "ויתור",
  waived_by: "ויתר",
  waive_reason: "סיבת הוויתור",
  ended_at: "הסתיים",
  // PKG-05
  capacity: "מספר משתתפים מרבי",
  attendance: "נוכחות",
  attended_at: "סימון נוכחות",
  enrolled_by: "נרשם על ידי",
  cancelled_at: "בוטל",
  cancelled_by: "בוטל על ידי",
  enrollment_id: "הרשמה לשיעור",
  starts_at: "התחלה",
  ends_at: "סיום",
  location: "מיקום",
  video_url: "קישור לשיחת הווידאו",
  outcome: "תוצאה",
  // CAL-06
  reminder_minutes: "תזכורת (דקות לפני הפגישה)",
  meeting_id: "פגישה",
  user_id: "משתמש",
  // team members (CAP-06: primary team)
  is_manager: "מנהל הצוות",
  is_primary: "צוות ראשי",
  // CON-01: the type of a contact's primary phone and email, and its further ones
  phone_type: "סוג הטלפון",
  email_type: "סוג האימייל",
  extra_phone: "טלפון נוסף",
  // CON-05: a further company of the contact, with the role there
  company_link: "חברה מקושרת",
  // CON-06: this contact's relation to another one (the phrase of its side; the other person is not named)
  relation: "קשר לאיש קשר אחר",
  // CON-03: a contact added to or removed from the deal (resolved to a name when read), and their role on it
  deal_contact: "איש קשר בעסקה",
  deal_contact_role: "תפקיד איש הקשר בעסקה",
  reverse_name: "הקשר מהצד השני",
  extra_email: "אימייל נוסף",
  // PRD-01, PRD-04 (products, product categories and units)
  sku: 'מק"ט',
  kind: "סוג",
  barcode: "ברקוד",
  category_id: "קטגוריה",
  unit_id: "יחידת מידה",
  vat_kind: 'מע"מ',
  billing: "חיוב",
  price_agorot: "מחיר",
  cost_agorot: "עלות ליחידה",
  price_includes_vat: 'המחיר כולל מע"מ',
  duration_minutes: "משך בדקות",
  is_active: "פעיל",
  // PKG-01: a punch card product's settings and a customer's card
  punch_entries: "מספר כניסות",
  punch_validity_count: "תוקף",
  punch_validity_unit: "יחידת תוקף",
  punch_meeting_type_ids: "סוגי פגישה בכרטיסייה",
  entries_total: "מספר כניסות",
  expires_on: "בתוקף עד",
  activated_at: "הופעלה",
  payment_void_at: "התשלום בוטל",
  former_contact_ids: "בעלים קודמים",
  // PKG-02: a used entry
  used_on: "תאריך הכניסה",
  returned_at: "הוחזרה",
  return_reason: "נימוק ההחזרה",
  // CAL-10: a booking page
  token: "קישור",
  intro: "הסבר",
  min_notice_minutes: "התראה מינימלית בדקות",
  max_days_ahead: "ימים קדימה",
  slot_step_minutes: "זמני התחלה כל (דקות)",
  questions: "שאלות מקדימות",
  archived_at: "ארכיון",
  parent_id: "קטגוריה ראשית",
  // LEAD-06: a conversion mapping (ids; the screen names the fields)
  lead_field_id: "שדה בליד",
  target_type: "עובר אל",
  target_field_id: "שדה יעד",
};

/** Hebrew for coded values, by field (GOL-01: a goal's metric, scope and period). */
export const VALUE_LABELS: Record<string, Record<string, string>> = {
  metric: Object.fromEntries(GOAL_METRICS.map((m) => [m.key, m.label])),
  scope: GOAL_SCOPE_LABELS,
  period: GOAL_PERIOD_LABELS,
  // LEAD-06
  target_type: { contact: "איש קשר", deal: "עסקה" },
  // DEAL-07 (null = one-time shows as empty)
  billing_kind: { monthly: "חודשית", yearly: "שנתית" },
  amount_source: { lines: "שורות המוצר", first_year: "שנה ראשונה" },
  // MSG-02 message templates
  message_type: MESSAGE_TYPE_LABELS,
  channel: TEMPLATE_CHANNEL_LABELS,
};
