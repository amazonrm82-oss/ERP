// What the automation builder offers, and how a rule reads in Hebrew.
// The database engine (migration 0009) is the source of truth for behavior.

export type Entity = "lead" | "contact" | "company" | "deal" | "task";
export type TriggerType =
  | "created"
  | "field_changed"
  | "task_completed"
  | "deal_won"
  | "deal_lost"
  | "no_activity"
  | "stuck_in_stage"
  | "birthday"
  | "task_due_soon"
  | "date_reached"
  | "payment_received"
  | "payment_confirmed"
  // AUT-04: commercial triggers
  | "quote_viewed"
  | "quote_accepted"
  | "quote_declined"
  | "quote_expired"
  | "document_recorded"
  | "meeting_scheduled"
  | "meeting_cancelled"
  | "meeting_no_show"
  // AUT-04 follow-up: a tax invoice or proforma passed its due date with a balance left
  | "debt_overdue"
  // AUT-03 (rest): a public form created or matched the record; a fixed schedule; the card's manual button
  | "form_submitted"
  | "schedule"
  | "manual"
  // RET-01: a contact or company became a dormant customer (CON-11's status; a scheduled scan)
  | "customer_dormant"
  // LNK-05: a payment link of the deal or contact failed, or was abandoned (opened and not paid in 24 hours, or expired unpaid)
  | "payment_link_failed"
  | "payment_link_abandoned"
  // DOC-18: the invoice provider issued a document through Mexuz; a tax invoice or proforma was paid in full
  | "document_issued"
  | "document_paid"
  // DOC-18 (468) ג: a credit invoice the provider issued through Mexuz (never document_issued)
  | "credit_invoice_issued"
  // SUB-06..SUB-09, owner (836) ד: the first declined try of a cycle of a recurring billing, and its last try declined
  | "recurring_charge_failed"
  | "recurring_charge_failed_final";

/** AUT-04: the plan flags a trigger may need (app.automation_trigger_feature). */
export type TriggerFeature = "payments" | "quotes" | "documents" | "payment_links" | "recurring_billing" | "recurring_auto_charge";

export type TriggerOption = {
  key: string;
  label: string;
  entity: Entity;
  type: TriggerType;
  // field_changed: which field; the "to" value is optional
  field?: "status_id" | "stage_id";
  // extra number the user enters
  number?: { key: "days" | "minutes"; label: string; default: number };
  // AUT-03: X days before or after a date field (field, days and direction are chosen in the builder)
  date?: true;
  // PAY-07: an optional minimum amount in shekels (stored as trigger_config.min_agorot); AUT-04: also "quote accepted", before VAT
  minAmount?: true;
  // AUT-04 follow-up: days after the due date (stored as trigger_config.days_overdue, 0..365)
  overdue?: true;
  // AUT-03: field_changed on any field chosen in the builder (built-in or custom), optionally to a value
  anyField?: true;
  // AUT-03: an optional form (trigger_config.form_id)
  form?: true;
  // AUT-03: a fixed schedule (trigger_config {frequency, time, days?})
  schedule?: true;
  // AUT-03: run from the record's card by a person
  manual?: true;
  // DOC-18 (471) ב: an optional filter of document types (trigger_config.doc_types; DOC_TYPE_TRIGGERS lists them)
  docTypes?: true;
};

export const TRIGGERS: TriggerOption[] = [
  { key: "lead:created", label: "ליד חדש נוצר", entity: "lead", type: "created" },
  { key: "lead:status", label: "סטטוס של ליד השתנה", entity: "lead", type: "field_changed", field: "status_id" },
  { key: "lead:no_activity", label: "ליד בלי פעילות", entity: "lead", type: "no_activity", number: { key: "days", label: "ימים בלי פעילות", default: 3 } },
  { key: "contact:created", label: "איש קשר חדש נוצר", entity: "contact", type: "created" },
  { key: "contact:birthday", label: "יום הולדת לאיש קשר", entity: "contact", type: "birthday" },
  { key: "contact:no_activity", label: "איש קשר בלי פעילות", entity: "contact", type: "no_activity", number: { key: "days", label: "ימים בלי פעילות", default: 30 } },
  { key: "company:created", label: "חברה חדשה נוצרה", entity: "company", type: "created" },
  { key: "deal:created", label: "עסקה חדשה נוצרה", entity: "deal", type: "created" },
  { key: "deal:stage", label: "עסקה עברה שלב", entity: "deal", type: "field_changed", field: "stage_id" },
  { key: "deal:won", label: "עסקה נסגרה בהצלחה", entity: "deal", type: "deal_won" },
  { key: "deal:lost", label: "עסקה אבדה", entity: "deal", type: "deal_lost" },
  { key: "deal:stuck", label: "עסקה תקועה באותו שלב", entity: "deal", type: "stuck_in_stage", number: { key: "days", label: "ימים באותו שלב", default: 14 } },
  { key: "deal:no_activity", label: "עסקה פתוחה בלי פעילות", entity: "deal", type: "no_activity", number: { key: "days", label: "ימים בלי פעילות", default: 7 } },
  { key: "task:created", label: "משימה חדשה נוצרה", entity: "task", type: "created" },
  { key: "task:completed", label: "משימה הושלמה", entity: "task", type: "task_completed" },
  { key: "task:due_soon", label: "משימה מתקרבת למועד", entity: "task", type: "task_due_soon", number: { key: "minutes", label: "דקות לפני המועד", default: 60 } },
  // AUT-03
  { key: "lead:date", label: "תאריך בליד", entity: "lead", type: "date_reached", date: true },
  { key: "contact:date", label: "תאריך באיש קשר", entity: "contact", type: "date_reached", date: true },
  { key: "company:date", label: "תאריך בחברה", entity: "company", type: "date_reached", date: true },
  { key: "deal:date", label: "תאריך בעסקה", entity: "deal", type: "date_reached", date: true },
  { key: "task:date", label: "תאריך במשימה", entity: "task", type: "date_reached", date: true },
  // PAY-07: a payment recorded on the deal or the contact (a payment on a deal with a contact starts both kinds of rules);
  // offered only with the `payments` plan flag (Lookups.payments)
  { key: "deal:payment", label: "התקבל תשלום בעסקה", entity: "deal", type: "payment_received", minAmount: true },
  { key: "contact:payment", label: "התקבל תשלום מאיש קשר", entity: "contact", type: "payment_received", minAmount: true },
  // PAY-07 (owner, 21 October 2026, answer 3): a payment inserted as confirmed, or moved from recorded to confirmed
  { key: "deal:payment_confirmed", label: "תשלום בעסקה אושר", entity: "deal", type: "payment_confirmed", minAmount: true },
  { key: "contact:payment_confirmed", label: "תשלום של איש קשר אושר", entity: "contact", type: "payment_confirmed", minAmount: true },
  // AUT-04: a quote's status changed (from the customer's page, the expiry job or the staff), on its deal and its contact
  { key: "deal:quote_viewed", label: "הצעת מחיר בעסקה נצפתה", entity: "deal", type: "quote_viewed" },
  { key: "contact:quote_viewed", label: "הצעת מחיר לאיש קשר נצפתה", entity: "contact", type: "quote_viewed" },
  { key: "deal:quote_accepted", label: "הצעת מחיר בעסקה אושרה", entity: "deal", type: "quote_accepted", minAmount: true },
  { key: "contact:quote_accepted", label: "הצעת מחיר לאיש קשר אושרה", entity: "contact", type: "quote_accepted", minAmount: true },
  { key: "deal:quote_declined", label: "הצעת מחיר בעסקה נדחתה", entity: "deal", type: "quote_declined" },
  { key: "contact:quote_declined", label: "הצעת מחיר לאיש קשר נדחתה", entity: "contact", type: "quote_declined" },
  { key: "deal:quote_expired", label: "תוקף הצעת מחיר בעסקה פג", entity: "deal", type: "quote_expired" },
  { key: "contact:quote_expired", label: "תוקף הצעת מחיר לאיש קשר פג", entity: "contact", type: "quote_expired" },
  // AUT-04: a document issued outside the system was recorded (DOC-01)
  { key: "deal:document", label: "נרשם מסמך בעסקה", entity: "deal", type: "document_recorded" },
  { key: "contact:document", label: "נרשם מסמך לאיש קשר", entity: "contact", type: "document_recorded" },
  // AUT-04: meetings linked to the record (of a weekly series only the first is "scheduled"; blocked time never)
  { key: "lead:meeting_scheduled", label: "נקבעה פגישה עם הליד", entity: "lead", type: "meeting_scheduled" },
  { key: "contact:meeting_scheduled", label: "נקבעה פגישה עם איש הקשר", entity: "contact", type: "meeting_scheduled" },
  { key: "company:meeting_scheduled", label: "נקבעה פגישה עם החברה", entity: "company", type: "meeting_scheduled" },
  { key: "deal:meeting_scheduled", label: "נקבעה פגישה בעסקה", entity: "deal", type: "meeting_scheduled" },
  { key: "lead:meeting_cancelled", label: "פגישה עם הליד בוטלה", entity: "lead", type: "meeting_cancelled" },
  { key: "contact:meeting_cancelled", label: "פגישה עם איש הקשר בוטלה", entity: "contact", type: "meeting_cancelled" },
  { key: "company:meeting_cancelled", label: "פגישה עם החברה בוטלה", entity: "company", type: "meeting_cancelled" },
  { key: "deal:meeting_cancelled", label: "פגישה בעסקה בוטלה", entity: "deal", type: "meeting_cancelled" },
  { key: "lead:meeting_no_show", label: "הליד לא הגיע לפגישה", entity: "lead", type: "meeting_no_show" },
  { key: "contact:meeting_no_show", label: "איש הקשר לא הגיע לפגישה", entity: "contact", type: "meeting_no_show" },
  { key: "company:meeting_no_show", label: "פגישה עם החברה: הלקוח לא הגיע", entity: "company", type: "meeting_no_show" },
  { key: "deal:meeting_no_show", label: "פגישה בעסקה: הלקוח לא הגיע", entity: "deal", type: "meeting_no_show" },
  // AUT-04 follow-up: a tax invoice or proforma of the deal / contact / company is past its due date with a balance left
  { key: "deal:debt_overdue", label: "חוב בעסקה עבר את מועדו", entity: "deal", type: "debt_overdue", overdue: true },
  { key: "contact:debt_overdue", label: "חוב של איש קשר עבר את מועדו", entity: "contact", type: "debt_overdue", overdue: true },
  // GAP-12 follow-up: a document of the company, of its contacts or of its deals (one company per document)
  { key: "company:debt_overdue", label: "חוב של חברה עבר את מועדו", entity: "company", type: "debt_overdue", overdue: true },
  // AUT-03 (rest): any field of the record changed (status and stage keep their own triggers above)
  { key: "lead:field", label: "שדה בליד השתנה", entity: "lead", type: "field_changed", anyField: true },
  { key: "contact:field", label: "שדה באיש קשר השתנה", entity: "contact", type: "field_changed", anyField: true },
  { key: "company:field", label: "שדה בחברה השתנה", entity: "company", type: "field_changed", anyField: true },
  { key: "deal:field", label: "שדה בעסקה השתנה", entity: "deal", type: "field_changed", anyField: true },
  // AUT-03: a public form created the lead or contact, or a repeat inquiry matched it
  { key: "lead:form", label: "נשלח טופס (ליד)", entity: "lead", type: "form_submitted", form: true },
  { key: "contact:form", label: "נשלח טופס (איש קשר)", entity: "contact", type: "form_submitted", form: true },
  // AUT-03: a fixed schedule over the records the conditions match
  { key: "lead:schedule", label: "לפי לוח זמנים: לידים", entity: "lead", type: "schedule", schedule: true },
  { key: "contact:schedule", label: "לפי לוח זמנים: אנשי קשר", entity: "contact", type: "schedule", schedule: true },
  { key: "company:schedule", label: "לפי לוח זמנים: חברות", entity: "company", type: "schedule", schedule: true },
  { key: "deal:schedule", label: "לפי לוח זמנים: עסקאות פתוחות", entity: "deal", type: "schedule", schedule: true },
  { key: "task:schedule", label: "לפי לוח זמנים: משימות פתוחות", entity: "task", type: "schedule", schedule: true },
  // AUT-03: a person runs the rule from the record's card
  { key: "lead:manual", label: "כפתור בכרטיס הליד", entity: "lead", type: "manual", manual: true },
  { key: "contact:manual", label: "כפתור בכרטיס איש הקשר", entity: "contact", type: "manual", manual: true },
  { key: "company:manual", label: "כפתור בכרטיס החברה", entity: "company", type: "manual", manual: true },
  { key: "deal:manual", label: "כפתור בכרטיס העסקה", entity: "deal", type: "manual", manual: true },
  // RET-01: once per customer and the day it became dormant (the business's thresholds, CON-11), from 08:00
  { key: "contact:customer_dormant", label: "איש קשר הפך ללקוח רדום", entity: "contact", type: "customer_dormant" },
  { key: "company:customer_dormant", label: "חברה הפכה ללקוח רדום", entity: "company", type: "customer_dormant" },
  // LNK-05 (owner (415) ג): the payment failed at the provider; the customer opened the page and did not pay in 24 hours, or
  // the link expired unpaid (one event per link). Offered only with the payments and payment_links plan keys.
  { key: "deal:payment_link_failed", label: "תשלום בקישור תשלום בעסקה נכשל", entity: "deal", type: "payment_link_failed" },
  { key: "contact:payment_link_failed", label: "תשלום בקישור תשלום של איש קשר נכשל", entity: "contact", type: "payment_link_failed" },
  { key: "deal:payment_link_abandoned", label: "קישור תשלום בעסקה ננטש", entity: "deal", type: "payment_link_abandoned" },
  { key: "contact:payment_link_abandoned", label: "קישור תשלום של איש קשר ננטש", entity: "contact", type: "payment_link_abandoned" },
  // DOC-18: a document the invoice provider issued through Mexuz (never a document typed by hand or taken in from the
  // provider; a credit invoice starts credit_invoice_issued instead, (468) ג), and a tax invoice or proforma whose balance
  // reached 0, or a tax invoice-receipt issued through Mexuz ((470) ב) or typed in Mexuz ((476) ב; never one pulled from the
  // provider), once per document.
  // "Overdue" is debt_overdue above.
  { key: "deal:document_issued", label: "הופק מסמך בעסקה", entity: "deal", type: "document_issued", docTypes: true },
  { key: "contact:document_issued", label: "הופק מסמך לאיש קשר", entity: "contact", type: "document_issued", docTypes: true },
  { key: "deal:document_paid", label: "מסמך בעסקה שולם במלואו", entity: "deal", type: "document_paid", docTypes: true },
  { key: "contact:document_paid", label: "מסמך של איש קשר שולם במלואו", entity: "contact", type: "document_paid", docTypes: true },
  // DOC-18 (468) ג: a credit invoice the provider issued through Mexuz
  { key: "deal:credit_invoice_issued", label: "הופקה חשבונית זיכוי בעסקה", entity: "deal", type: "credit_invoice_issued" },
  { key: "contact:credit_invoice_issued", label: "הופקה חשבונית זיכוי לאיש קשר", entity: "contact", type: "credit_invoice_issued" },
  // SUB-06..SUB-09, owner (836) ד: the provider declined an automatic charge of a recurring billing of the deal or contact:
  // its cycle's first declined try, and separately its last try (day 7) declined; once per cycle each, never a failure on our
  // side or a cycle already settled. Offered only with recurring_billing, recurring_auto_charge and payments; a send step
  // takes a service template only.
  { key: "deal:recurring_charge_failed", label: "חיוב חוזר נכשל בעסקה", entity: "deal", type: "recurring_charge_failed" },
  { key: "contact:recurring_charge_failed", label: "חיוב חוזר נכשל לאיש קשר", entity: "contact", type: "recurring_charge_failed" },
  { key: "deal:recurring_charge_failed_final", label: "חיוב חוזר נכשל סופית בעסקה", entity: "deal", type: "recurring_charge_failed_final" },
  { key: "contact:recurring_charge_failed_final", label: "חיוב חוזר נכשל סופית לאיש קשר", entity: "contact", type: "recurring_charge_failed_final" },
];

/** LNK-05: the payment link triggers; their send steps take a service template only (owner (416) א). */
export const PAYMENT_LINK_TRIGGERS: readonly TriggerType[] = ["payment_link_failed", "payment_link_abandoned"];

/** Owner (836) ד: the recurring charge triggers; their send steps take a service template only, like the payment link ones. */
export const RECURRING_CHARGE_TRIGGERS: readonly TriggerType[] = ["recurring_charge_failed", "recurring_charge_failed_final"];

/** The message types a payment link or recurring charge rule's send step may use (= app.automations_payment_link_service_check
 * and app.automations_recurring_charge_service_check). */
export const PAYMENT_LINK_SERVICE_TYPES: readonly string[] = ["requested_document", "collection"];

/** Whether a trigger's send steps take a service template only (payment link and recurring charge triggers). */
export function serviceOnlyTrigger(trigger: TriggerType): boolean {
  return PAYMENT_LINK_TRIGGERS.includes(trigger) || RECURRING_CHARGE_TRIGGERS.includes(trigger);
}

/** Why a payment link or recurring charge rule's send step cannot use the template, or null. */
export function paymentLinkServiceOnly(trigger: TriggerType, messageType: string | undefined): string | null {
  if (!serviceOnlyTrigger(trigger)) return null;
  if (messageType !== undefined && PAYMENT_LINK_SERVICE_TYPES.includes(messageType)) return null;
  if (RECURRING_CHARGE_TRIGGERS.includes(trigger)) {
    return "הודעה על חיוב חוזר שנכשל נשלחת רק מתבנית שירות (מסמך מבוקש או גבייה), לא מתבנית שיווקית. בחרו תבנית אחרת.";
  }
  return "תזכורת על קישור תשלום נשלחת רק מתבנית שירות (מסמך מבוקש או גבייה), לא מתבנית שיווקית. בחרו תבנית אחרת.";
}

/** The most days after the due date a debt rule may wait (app.scheduled_debt_overdue). */
export const DEBT_OVERDUE_MAX_DAYS = 365;

/** The plan flag a trigger type needs, or null for a core trigger (mirrors app.automation_trigger_feature). */
export function triggerFeature(type: TriggerType): TriggerFeature | null {
  if (type === "payment_received" || type === "payment_confirmed") return "payments";
  if (type === "quote_viewed" || type === "quote_accepted" || type === "quote_declined" || type === "quote_expired") return "quotes";
  if (type === "document_recorded" || type === "document_issued" || type === "document_paid" || type === "credit_invoice_issued") return "documents";
  if (type === "payment_link_failed" || type === "payment_link_abandoned") return "payment_links";
  if (type === "recurring_charge_failed" || type === "recurring_charge_failed_final") return "recurring_auto_charge";
  return null;
}

/** Why a trigger cannot be saved without its plan flag. */
export const FEATURE_MISSING: Record<TriggerFeature, string> = {
  payments: "תשלומים אינם כלולים בתוכנית של העסק.",
  quotes: "הצעות מחיר אינן כלולות בתוכנית של העסק.",
  documents: "מסמכים אינם כלולים בתוכנית של העסק.",
  payment_links: "קישורי תשלום אינם כלולים בתוכנית של העסק.",
  recurring_billing: "חיובים חוזרים אינם כלולים בתוכנית של העסק.",
  recurring_auto_charge: "חיוב אוטומטי של חיובים חוזרים אינו כלול בתוכנית של העסק.",
};

/** Every plan flag a trigger type needs (mirrors app.automation_trigger_flags): debt needs documents and payments. */
export function triggerFlags(type: TriggerType): TriggerFeature[] {
  if (type === "debt_overdue" || type === "document_paid") return ["documents", "payments"];
  if (type === "payment_link_failed" || type === "payment_link_abandoned") return ["payments", "payment_links"];
  if (type === "recurring_charge_failed" || type === "recurring_charge_failed_final") return ["recurring_billing", "recurring_auto_charge", "payments"];
  const feature = triggerFeature(type);
  return feature ? [feature] : [];
}

/** Whether the builder offers a trigger: one that needs plan flags only with all of them; a saved rule keeps its own. */
export function triggerOffered(trigger: TriggerOption, lookups: Partial<Record<TriggerFeature, boolean>>, current?: string): boolean {
  return triggerFlags(trigger.type).every((flag) => !!lookups[flag]) || trigger.key === current;
}

export type ConditionOption = {
  key: string;
  label: string;
  entities: Entity[];
  field: string;
  op: "eq" | "gte" | "has_tag" | "empty";
  // where the value comes from in the builder
  input: "source" | "status" | "tag" | "pipeline" | "shekels" | "task_type" | "none";
};

export const CONDITIONS: ConditionOption[] = [
  { key: "source", label: "המקור הוא", entities: ["lead", "contact", "deal"], field: "source_id", op: "eq", input: "source" },
  { key: "status", label: "הסטטוס הוא", entities: ["lead"], field: "status_id", op: "eq", input: "status" },
  { key: "tag", label: "יש תגית", entities: ["lead", "contact", "company", "deal"], field: "tag_ids", op: "has_tag", input: "tag" },
  { key: "pipeline", label: "בתהליך המכירה", entities: ["deal"], field: "pipeline_id", op: "eq", input: "pipeline" },
  { key: "amount", label: "השווי לפחות (₪)", entities: ["deal"], field: "amount_agorot", op: "gte", input: "shekels" },
  { key: "no_owner", label: "אין אחראי", entities: ["lead", "contact", "company", "deal", "task"], field: "owner_id", op: "empty", input: "none" },
  { key: "task_type", label: "סוג המשימה הוא", entities: ["task"], field: "task_type", op: "eq", input: "task_type" },
];

export type ActionType =
  | "create_task"
  | "notify"
  | "assign_owner"
  | "add_tag"
  | "set_lead_status"
  | "move_deal_stage"
  | "set_field"
  | "create_deal"
  | "create_note"
  | "create_quote"
  // AUT-02 (rest): a project on the deal or the contact, plain or from a project template (plan key projects)
  | "create_project"
  // SMS-02: one SMS of the business's SMS template to the record (a deal: its contact)
  | "send_sms"
  // AUT-08: one email of the business's email template to the record (a deal: its contact)
  | "send_email"
  // (821) א: one WhatsApp of the business's Meta-approved Cloud template to the record (a deal: its contact)
  | "send_whatsapp"
  // DOC-18: a task to issue a document from the deal or the contact (never a document, never a request to the provider)
  | "prepare_document"
  // AUT-12: run another rule of the same business and record type (plan key automation_flows)
  | "run_automation"
  // AUT-14: summarize or classify the record through AI, saved as a note or a field (never sent to a customer)
  | "ai_step"
  // AUT-09 (owner (779) א): one signed delivery (ids only) to ONE of the business's outgoing webhook destinations
  | "call_webhook";

export const ACTION_LABELS: Record<ActionType, string> = {
  create_task: "יצירת משימה",
  notify: "התראה במערכת",
  assign_owner: "הקצאת אחראי",
  add_tag: "הוספת תגית",
  set_lead_status: "שינוי סטטוס ליד",
  move_deal_stage: "העברת עסקה לשלב",
  set_field: "עדכון שדה",
  create_deal: "יצירת עסקה",
  create_note: "הוספת הערה",
  create_quote: "יצירת הצעת מחיר מתבנית",
  create_project: "יצירת פרויקט",
  send_sms: "שליחת SMS",
  send_email: "שליחת אימייל",
  send_whatsapp: "שליחת WhatsApp",
  prepare_document: "הכנת מסמך להפקה",
  run_automation: "הפעלת אוטומציה אחרת",
  ai_step: "צעד AI",
  call_webhook: "שליחה ל-webhook",
};

export function actionsFor(entity: Entity): ActionType[] {
  const all: ActionType[] = [
    "create_task",
    "create_deal",
    "create_note",
    "create_quote",
    "create_project",
    "send_sms",
    "send_email",
    "send_whatsapp",
    "prepare_document",
    "notify",
    "assign_owner",
    "add_tag",
    "set_lead_status",
    "move_deal_stage",
    "set_field",
    "ai_step",
    "call_webhook",
    "run_automation",
  ];
  return all.filter(
    (type) =>
      // AUT-02: a lead becomes a deal by conversion
      (type !== "create_deal" || entity !== "lead") &&
      // AUT-02: a quote is made on a deal or a contact
      (type !== "create_quote" || entity === "deal" || entity === "contact") &&
      // AUT-02 (rest): a project is made on a deal or a contact
      (type !== "create_project" || entity === "deal" || entity === "contact") &&
      // DOC-18: a document is issued from a deal or a contact
      (type !== "prepare_document" || entity === "deal" || entity === "contact") &&
      // SMS-02: an SMS goes to a lead, a contact or a deal's contact
      (type !== "send_sms" || entity === "lead" || entity === "contact" || entity === "deal") &&
      // AUT-08: an email goes to a lead, a contact or a deal's contact
      (type !== "send_email" || entity === "lead" || entity === "contact" || entity === "deal") &&
      // (821) א: a WhatsApp goes to a lead, a contact or a deal's contact
      (type !== "send_whatsapp" || entity === "lead" || entity === "contact" || entity === "deal") &&
      // AUT-14: an AI step summarizes or classifies a lead, a contact or a deal
      (type !== "ai_step" || entity === "lead" || entity === "contact" || entity === "deal") &&
      (type !== "add_tag" || entity !== "task") &&
      (type !== "set_lead_status" || entity === "lead") &&
      (type !== "move_deal_stage" || entity === "deal"),
  );
}

/**
 * AUT-01: the built-in fields a "set_field" step may write (the engine, app.run_automation_actions, accepts the
 * same list; tests/unit/automation-set-field.test.ts reads the migration). Status, stage, owner and tags have their
 * own actions; custom fields are "cf:<key>". Part B (owner, 18 October 2026): the preferred channel and language and
 * the expected close date; never a name or a phone (an automation does not rewrite identity).
 */
export type BuiltinSetField = "source_id" | "task_type" | "preferred_channel" | "preferred_locale" | "expected_close_date";
/**
 * Whether the builder offers an action: a quote step only with the plan's quotes flag, an SMS step only with the sms flag
 * (SMS-02, review F1); a saved rule keeps its own.
 */
export function actionOffered(
  type: ActionType,
  lookups: { quotes?: boolean; projects?: boolean; sms?: boolean; documents?: boolean; automationFlows?: boolean; aiAutomation?: boolean; callWebhook?: boolean; whatsapp?: boolean },
  current?: string,
): boolean {
  if (type === current) return true;
  // AUT-12 (owner (583) ב): chaining only with the plan's automation_flows key
  if (type === "run_automation") return !!lookups.automationFlows;
  if (type === "create_quote") return !!lookups.quotes;
  // AUT-02 (rest): a project step only with the plan's projects key
  if (type === "create_project") return !!lookups.projects;
  // DOC-18: a document step only with the plan's documents key
  if (type === "prepare_document") return !!lookups.documents;
  if (type === "send_sms") return !!lookups.sms;
  // (821) א: a WhatsApp step only with the plan's whatsapp_inbox key
  if (type === "send_whatsapp") return !!lookups.whatsapp;
  // AUT-14 (owner (701) ב): an AI step only while the plan leaves the automations AI credits
  if (type === "ai_step") return !!lookups.aiAutomation;
  // AUT-09: a webhook step only with api_access and for owners and admins (the database refuses anyone else's new step)
  if (type === "call_webhook") return !!lookups.callWebhook;
  return true;
}

export const BUILTIN_SET_FIELDS: Array<{ key: BuiltinSetField; label: string; entities: Entity[] }> = [
  { key: "source_id", label: "מקור", entities: ["lead", "contact", "deal"] },
  { key: "task_type", label: "סוג המשימה", entities: ["task"] },
  { key: "preferred_channel", label: "ערוץ מועדף", entities: ["lead", "contact"] },
  { key: "preferred_locale", label: "שפה מועדפת", entities: ["lead", "contact"] },
  { key: "expected_close_date", label: "תאריך סגירה צפוי", entities: ["deal"] },
];

export const TASK_TYPES = [
  { value: "todo", label: "משימה" },
  { value: "call", label: "שיחה" },
  { value: "meeting", label: "פגישה" },
  { value: "follow_up", label: "מעקב" },
] as const;

/**
 * The builder's trigger of a stored rule. A field_changed rule on status or stage reads as its own trigger; any other
 * field reads as "a field changed" (AUT-03).
 */
export function triggerOf(entity: string, type: string, config: Record<string, unknown>): TriggerOption | undefined {
  const same = TRIGGERS.filter((t) => t.entity === entity && t.type === type);
  return same.find((t) => t.field && t.field === config.field) ?? same.find((t) => !t.field);
}

/** DOC-18: the documents a prepare_document step may ask for (= the issue page's types; app.automation_prepare_document). */
export const PREPARE_DOCUMENT_TYPES = ["tax_invoice", "tax_invoice_receipt", "receipt", "proforma"] as const;
export type PrepareDocumentType = (typeof PREPARE_DOCUMENT_TYPES)[number];

export function isPrepareDocumentType(value: unknown): value is PrepareDocumentType {
  return typeof value === "string" && (PREPARE_DOCUMENT_TYPES as readonly string[]).includes(value);
}

/**
 * DOC-18 (471) ב: the document types a document trigger may be narrowed to (= app.automation_doc_types; keep in step).
 * An invoice-receipt is paid on issue, a receipt is never a debt, so "paid" offers three.
 */
export const DOC_TYPE_TRIGGERS: Partial<Record<TriggerType, readonly string[]>> = {
  document_issued: ["tax_invoice", "tax_invoice_receipt", "receipt", "proforma"],
  document_paid: ["tax_invoice", "tax_invoice_receipt", "proforma"],
};

/** Why a stored or chosen document-type filter is refused, or null (= app.automation_doc_types_problem). */
export function docTypesProblem(type: TriggerType, value: unknown): "not_allowed" | "shape" | "unknown" | "repeated" | null {
  if (value === undefined) return null;
  const allowed = DOC_TYPE_TRIGGERS[type];
  if (!allowed) return "not_allowed";
  if (!Array.isArray(value) || value.length === 0) return "shape";
  if (value.some((item) => typeof item !== "string" || !allowed.includes(item))) return "unknown";
  if (new Set(value).size !== value.length) return "repeated";
  return null;
}
