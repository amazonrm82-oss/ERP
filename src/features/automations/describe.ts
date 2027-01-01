import { DOCUMENT_TYPE_LABELS } from "@/features/documents/schema";

import { ACTION_LABELS, isPrepareDocumentType, triggerOf, type ActionType, type Entity } from "./definitions";
import type { Lookups } from "./queries";
import { describeConditions } from "./conditions";
import { FLOW_STEP_LABELS, waitText } from "./flow";
import { describeCreateDeal, describeCreateProject, describeCreateQuote } from "./create-records";
import { describeDateTrigger } from "./date-trigger";
import { describeFieldTrigger } from "./field-trigger";
import { describeScheduleTrigger } from "./schedule-trigger";
import { describeSendEmail } from "./send-email";
import { describeSendSms } from "./send-sms";
import { describeSendWhatsapp } from "./send-whatsapp";
import { describeAiStep } from "./ai-step";
import { describeSetField } from "./set-field";

type Json = Record<string, unknown>;

const nameIn = (list: Array<{ id: string; name: string }>, id: unknown) => list.find((item) => item.id === id)?.name ?? "(נמחק)";

/** "כאשר … אם … אז …" for a stored rule. */
export function describeRule(
  rule: { entity: string; triggerType: string; triggerConfig: Json; conditions: Json[]; actions: Json[] },
  lookups: Lookups,
): { when: string; conditions: string[]; actions: string[] } {
  const stages = lookups.pipelines.flatMap((p) => p.stages);
  const trigger = triggerOf(rule.entity, rule.triggerType, rule.triggerConfig);
  let when = trigger?.label ?? "טריגר לא מוכר";
  if (trigger?.field && rule.triggerConfig.to) {
    when += ` ל"${trigger.field === "status_id" ? nameIn(lookups.statuses, rule.triggerConfig.to) : nameIn(stages, rule.triggerConfig.to)}"`;
  }
  if (trigger?.number) {
    const n = rule.triggerConfig[trigger.number.key];
    when += trigger.number.key === "days" ? ` (${n} ימים)` : ` (${n} דקות לפני)`;
  }
  if (trigger?.minAmount && typeof rule.triggerConfig.min_agorot === "number") {
    // AUT-04 (owner, answer 4 ב): a quote's minimum is before VAT
    when += ` (לפחות ₪${(rule.triggerConfig.min_agorot / 100).toLocaleString("he-IL")}${trigger.type === "quote_accepted" ? " לפני מע״מ" : ""})`;
  }
  // AUT-04 follow-up: days after the due date
  if (trigger?.overdue && typeof rule.triggerConfig.days_overdue === "number" && rule.triggerConfig.days_overdue > 0) {
    when += ` (${rule.triggerConfig.days_overdue} ימים אחרי המועד)`;
  }
  // DOC-18 (471) ב: the chosen document types
  if (trigger?.docTypes && Array.isArray(rule.triggerConfig.doc_types) && rule.triggerConfig.doc_types.length > 0) {
    const labels = (rule.triggerConfig.doc_types as unknown[]).map((type) =>
      typeof type === "string" && type in DOCUMENT_TYPE_LABELS ? DOCUMENT_TYPE_LABELS[type as keyof typeof DOCUMENT_TYPE_LABELS] : "סוג לא מוכר",
    );
    when += ` (${labels.join(", ")})`;
  }
  if (trigger?.date) {
    when += `: ${describeDateTrigger(trigger.entity, rule.triggerConfig, lookups)}`;
  }
  // AUT-03
  if (trigger?.anyField) {
    when += `: ${describeFieldTrigger(trigger.entity, rule.triggerConfig, lookups)}`;
  }
  if (trigger?.form) {
    when += rule.triggerConfig.form_id ? `: ${nameIn(lookups.forms ?? [], rule.triggerConfig.form_id)}` : ": כל טופס";
  }
  if (trigger?.schedule) {
    when += `: ${describeScheduleTrigger(rule.triggerConfig)}`;
  }

  // AUT-05: "or" groups, linked records and time conditions
  const conditions = describeConditions(rule.conditions, lookups, rule.entity as Entity);

  const actions = rule.actions.map((a) => {
    const label = ACTION_LABELS[a.type as ActionType] ?? "פעולה";
    switch (a.type) {
      case "create_task": {
        const due =
          typeof a.due_in_business_days === "number"
            ? a.due_in_business_days === 0
              ? ", ביום העבודה הקרוב"
              : `, בעוד ${a.due_in_business_days} ימי עסקים`
            : a.due_in_minutes
              ? `, בעוד ${a.due_in_minutes} דקות`
              : a.due_in_days
                ? `, בעוד ${a.due_in_days} ימים`
                : "";
        const who = a.assign === "user" ? `, ל${nameIn(lookups.members, a.user_id)}` : ", לאחראי";
        return `${label}: "${a.title}"${due}${who}`;
      }
      case "notify":
        return `${label} ל${a.to === "admins" ? "מנהלי המערכת" : a.to === "user" ? nameIn(lookups.members, a.user_id) : "האחראי"}: "${a.title}"`;
      case "assign_owner":
        return a.mode === "user"
          ? `${label}: ${nameIn(lookups.members, a.user_id)}`
          : `${label} בסבב${a.team_id ? ` בצוות ${nameIn(lookups.teams, a.team_id)}` : ""}`;
      case "add_tag":
        return `${label}: ${nameIn(lookups.tags, a.tag_id)}`;
      case "set_lead_status": {
        const status = lookups.statuses.find((s) => s.id === a.status_id);
        if (status?.kind !== "disqualified") return `${label}: ${nameIn(lookups.statuses, a.status_id)}`;
        const reason = lookups.reasons.find((r) => r.id === a.reason_id)?.name;
        return `${label}: ${status.name}, ${reason ? `סיבה: ${reason}` : "בלי סיבה"}`;
      }
      case "move_deal_stage":
        return `${label}: ${nameIn(stages, a.stage_id)}`;
      case "set_field":
        return `${label}: ${describeSetField(rule.entity as Entity, String(a.field ?? ""), a.value, lookups)}`;
      case "create_deal":
        return `${label}: ${describeCreateDeal(a, lookups)}`;
      case "create_note":
        return `${label}: "${String(a.body ?? "")}"`;
      case "create_quote":
        return `${label}: ${describeCreateQuote(a, lookups)}`;
      case "create_project":
        return `${label}: ${describeCreateProject(a, lookups)}`;
      case "send_sms":
        return `${label}: ${describeSendSms(a, lookups)}`;
      case "send_email":
        return `${label}: ${describeSendEmail(a, lookups)}`;
      case "send_whatsapp":
        return `${label}: ${describeSendWhatsapp(a, lookups)}`;
      case "prepare_document":
        // DOC-18: a task to issue the document; nothing is issued by the rule
        return `${label}: ${isPrepareDocumentType(a.document_type) ? DOCUMENT_TYPE_LABELS[a.document_type] : "סוג לא ידוע"} (משימה לאחראי, בלי הפקה אוטומטית)`;
      case "ai_step":
        // AUT-14: summarize or classify through AI, saved on the record (never sent to a customer)
        return `${label}: ${describeAiStep(a, rule.entity as Entity, lookups.fields)}`;
      case "call_webhook":
        // AUT-09: one of the business's outgoing webhook destinations (owners and admins see the names)
        return `${label}: ${(lookups.webhooks ?? []).find((w) => w.id === a.webhook_id)?.name ?? "כתובת שמורה"}`;
      case "run_automation":
        // AUT-12: another rule of the same record type
        return `${label}: "${nameIn(lookups.automations ?? [], a.automation_id)}"`;
      // AUT-10: waits and branches
      case "wait": {
        if (!Array.isArray(a.conditions)) return `${FLOW_STEP_LABELS.wait}: ${waitText(a.amount, a.unit)}`;
        const conditions = describeConditions(a.conditions as Json[], lookups, rule.entity as Entity).join(" וגם ");
        return `${FLOW_STEP_LABELS.wait_until}: ${conditions} (עד ${waitText(a.amount, a.unit)})`;
      }
      case "branch_if":
      case "branch_elif":
        return `${FLOW_STEP_LABELS[a.type]}: ${describeConditions(Array.isArray(a.conditions) ? (a.conditions as Json[]) : [], lookups, rule.entity as Entity).join(" וגם ")}`;
      case "wait_else":
      case "wait_end":
      case "branch_else":
      case "branch_end":
        return FLOW_STEP_LABELS[a.type];
      default:
        return label;
    }
  });
  return { when, conditions, actions };
}

export const STEP_ERRORS: Record<string, string> = {
  "the record no longer exists": "הרשומה כבר לא קיימת",
  "nobody to notify": "אין למי לשלוח התראה (לרשומה אין אחראי)",
  "nobody is available": "אף חבר צוות לא זמין לסבב",
  "the user is not an active member": "המשתמש כבר לא פעיל",
  "the team no longer exists": "הצוות נמחק",
  "the tag no longer exists": "התגית נמחקה",
  "the status no longer exists": "הסטטוס נמחק",
  "the stage is not in this deal's pipeline": "השלב לא שייך לתהליך המכירה של העסקה",
  "daily limit for this record reached": "הגיע למגבלה של 20 הרצות ביום לרשומה",
  // AUT-07: the run was skipped at 110% of the plan's monthly runs
  "the monthly automation runs of the plan are used up": "ההרצות החודשיות של החבילה נוצלו. האוטומציות יחזרו לרוץ בתחילת החודש הבא או אחרי הגדלת החבילה.",
  // AUT-01: a set_field step
  "the field does not fit this record": "השדה לא מתאים לסוג הרשומה",
  "the field no longer exists": "השדה נמחק או הוסתר",
  "the value does not fit the field": "הערך לא מתאים לשדה",
  "the field is read-only": "השדה לקריאה בלבד וכבר מלא",
  "the value is already on another record": "הערך כבר קיים ברשומה אחרת, והשדה ייחודי",
  "the source no longer exists": "המקור נמחק או הוסתר",
  // AUT-02: create_deal and create_note steps
  "a lead becomes a deal by conversion": "ליד הופך לעסקה בהמרה, לא באוטומציה",
  "the pipeline no longer exists": "תהליך המכירה נמחק",
  "the stage is not an open stage of the pipeline": "השלב נמחק, נסגר או לא שייך לתהליך המכירה",
  "the pipeline has no open stage": "בתהליך המכירה אין שלב פתוח",
  "the amount is invalid": "סכום העסקה לא תקין",
  "the plan record limit is reached": "הגעתם למספר הרשומות שהחבילה מאפשרת",
  "the note is empty": "ההערה ריקה",
  "the task is not linked to a record": "המשימה לא מקושרת לרשומה פעילה",
  // AUT-02 (rest): a create_quote step
  "a quote is made on a deal or a contact": "הצעת מחיר נוצרת רק לעסקה או לאיש קשר",
  "the record is in the recycle bin": "הרשומה בסל המחזור",
  "quotes are not in the plan": "הצעות מחיר אינן כלולות בתוכנית של העסק",
  "the quote template no longer exists": "תבנית הצעת המחיר נמחקה",
  // DEAL-12: quotes are in shekels (trigger quotes_zz_deal_currency)
  "a deal with a foreign amount takes no quote": "העסקה במטבע זר. העבירו קודם את העסקה לשקלים ואז צרו הצעת מחיר",
  // AUT-02 (rest): a create_project step (app.automation_create_project)
  "a project is made on a deal or a contact": "פרויקט נוצר רק לעסקה או לאיש קשר",
  "projects are not in the plan": "פרויקטים אינם כלולים בתוכנית של העסק",
  "the projects module is off": "מודול הפרויקטים כבוי",
  "the project template no longer exists": "תבנית הפרויקט נמחקה או כובתה",
  "the business cannot write": "העסק לקריאה בלבד",
  // AUT-03: a scheduled run on one record raised; the record is skipped for that scheduled time
  "the run stopped with an error": "ההרצה נעצרה בשגיאה ודולגה במועד הזה",
  // SMS-02: a send_sms step (app.automation_send_sms)
  "an SMS goes to a lead, a contact or a deal's contact": "הודעת SMS נשלחת רק לליד, לאיש קשר או לאיש הקשר של עסקה",
  "the deal has no contact": "לעסקה אין איש קשר פעיל",
  "the record has no phone": "לרשומה אין מספר טלפון",
  "the SMS template no longer exists": "תבנית ה-SMS נמחקה",
  "the template is not an SMS template": "התבנית שנבחרה אינה תבנית SMS",
  "this message type is not sent by an automation": "את סוג ההודעה הזה המערכת שולחת לבד, ולא מאוטומציה",
  "collection messages are not in the plan": "הודעות גבייה אינן כלולות בתוכנית של העסק",
  // review F1: the plan's sms flag; F4: a button run's collection SMS needs the presser's payments right
  "SMS is not in the plan": "שליחת SMS אינה כלולה בחבילה של העסק",
  // SMS-06 follow-up: no SMS balance was ever loaded, or it was cleared (the channel is off)
  "the business has no SMS balance": "לא נשלח: לעסק אין יתרת SMS. אפשר להוסיף חבילה ב\"הגדרות > חבילה ושימוש\"",
  "collection messages need the payments right of the person who pressed": "הודעת גבייה נשלחת מכפתור רק כשמי שלחץ רושם תשלומים",
  "the SMS template is off": "תבנית ה-SMS כבויה",
  "the SMS template cannot be sent": "התבנית לא תישלח: יש בה שדה שלא מתאים לסוג ההודעה, קישור חיצוני, או שהיא ארוכה מדי",
  // SGN-03 review M1: a template the system sends itself (SMS and email steps)
  "the system sends this template itself, not an automation": "את התבנית הזו המערכת שולחת לבד, ולא אוטומציה",
  // AUT-08: a send_email step (app.automation_send_email)
  "an email goes to a lead, a contact or a deal's contact": "הודעת אימייל נשלחת רק לליד, לאיש קשר או לאיש הקשר של עסקה",
  "the record has no email": "לרשומה אין כתובת אימייל",
  "the email template no longer exists": "תבנית האימייל נמחקה",
  "the template is not an email template": "התבנית שנבחרה אינה תבנית אימייל",
  "the email template is off": "תבנית האימייל כבויה",
  "the email template cannot be sent": "התבנית לא תישלח: יש בה שדה שלא מתאים לסוג ההודעה, קישור חיצוני, או שהיא ארוכה מדי",
  // EML-02 (15 November 2026, migration card_email_fields): both steps
  "the template holds a field an automation cannot fill": "התבנית לא תישלח מאוטומציה: יש בה שדה שאוטומציה לא ממלאת. בחרו תבנית אחרת או תקנו אותה",
  "the business address or phone is missing for a marketing message": "הודעה שיווקית לא תישלח: חסרים כתובת או טלפון העסק בהגדרות המסמכים",
  // (821) א: a send_whatsapp step (app.automation_send_whatsapp)
  "a WhatsApp goes to a lead, a contact or a deal's contact": "הודעת WhatsApp נשלחת רק לליד, לאיש קשר או לאיש הקשר של עסקה",
  "WhatsApp is not in the plan": "WhatsApp אינו כלול בחבילה של העסק",
  "the WhatsApp template no longer exists": "תבנית ה-WhatsApp נמחקה",
  "this WhatsApp template is not sent by an automation": "תבנית WhatsApp מסוג אימות לא נשלחת מאוטומציה",
  "the WhatsApp template has more values than an automation fills": "בתבנית ה-WhatsApp יותר משלושה משתנים, ואוטומציה ממלאת עד שלושה",
  "the WhatsApp template is not approved by Meta": "לא נשלח: תבנית ה-WhatsApp לא מאושרת כרגע ב-Meta",
  "the business cannot send WhatsApp now": "לא נשלח: WhatsApp לא זמין כרגע בעסק (אין מספר מחובר, ארנק טעון או ספק פעיל)",
  "the WhatsApp template's values cannot be filled": "לא נשלח: לא ניתן למלא את המשתנים של התבנית (למשל שם פרטי חסר)",
  // owner (881) ב, (882) ב: the step's message type and fields (app.automation_send_whatsapp_step)
  "the WhatsApp step's message type is not valid": "לא נשלח: סוג ההודעה שנבחר לא מתאים לתבנית ה-WhatsApp",
  "the WhatsApp step's fields are not valid": "לא נשלח: השדות שנבחרו למשתנים לא מתאימים לתבנית ה-WhatsApp",
  // DOC-18: a prepare_document step (app.automation_prepare_document)
  "a document is prepared on a deal or a contact": "מסמך מוכן להפקה רק מעסקה או מאיש קשר",
  "the document type is invalid": "סוג המסמך שנבחר לא מוכר",
  "documents are not in the plan": "מסמכים אינם כלולים בחבילה של העסק",
  // AUT-09: a call_webhook step (app.automation_call_webhook)
  "the webhook destination was deleted": "לא נשלח: כתובת ה-webhook נמחקה",
  "the webhook destination is switched off": "לא נשלח: כתובת ה-webhook כבויה",
  "the business cannot send webhooks now": "לא נשלח: העסק לא פעיל כרגע",
  "outgoing webhooks are not in the plan": "לא נשלח: API ו-webhooks יוצאים אינם כלולים בחבילה של העסק",
  "the webhook step runs only inside an automation run": "לא נשלח: הצעד רץ רק בתוך הרצה של אוטומציה",
  // another run of the same rule on the same record holds the step's lock; AUT-06 tries the step again later
  "another call of this rule for this record is in progress": "לא נשלח עכשיו: הרצה אחרת של הכלל הזה שולחת כרגע ל-webhook על אותה רשומה. ננסה שוב",
  // the same for a run AUT-06 never retries (a button press, a test run): no promise of a retry
  "another call of this rule for this record is in progress, try again": "לא נשלח: הרצה אחרת של הכלל הזה שולחת כרגע ל-webhook על אותה רשומה. נסו שוב בעוד רגע",
  // AUT-12: chaining (owner (581) א, (582) ב, (583) ב)
  "advanced automations are not in the plan": "לא רץ: שרשור, המתנה ופיצול לענפים אינם כלולים בחבילה של העסק",
  // a run past the chain's depth (owner (582) ב); a rule already in the chain is skipped silently (591 ב)
  "automation chain too deep": "נעצר: שרשרת האוטומציות הגיעה ל-3 אוטומציות זו אחר זו",
  "the automation to run is not in the plan": "הטריגר של האוטומציה שנבחרה להפעלה אינו כלול בחבילה של העסק",
  "the automation to run no longer exists": "האוטומציה שנבחרה להפעלה נמחקה או שהיא לסוג רשומה אחר",
  "the automation to run is off": "האוטומציה שנבחרה להפעלה כבויה",
  "the automation to run was skipped": "האוטומציה שנבחרה להפעלה דולגה. הסיבה ביומן ההרצות שלה",
  // AUT-10: waits and branches
  "the waits and branches of the automation are not valid": "המבנה של ההמתנות והפיצולים לא תקין. כדאי לערוך את האוטומציה",
  "the automation was switched off while waiting": "נעצר: האוטומציה כובתה בזמן ההמתנה",
  "the business is closed": "נעצר: העסק סגור או לקריאה בלבד",
  // owner (596) ב: after a wait the rule's own conditions are judged again before the remaining steps
  "the conditions of the automation no longer hold": "נעצר: התנאים כבר לא מתקיימים",
  // owner (596) ב: the lead still exists but was converted or moved to a status of kind converted or disqualified; owner
  // (662) א: also a deal moved to a lost stage (the database keeps this one text for both, end reason record_closed)
  "the lead was converted or marked not relevant": "נעצר: הרשומה נסגרה (הליד הומר או סומן לא רלוונטי, או שהעסקה אבדה)",
  // RVW-154 (ב): a merge moves a waiting run to the kept record, unless the same rule already waits there
  "the record was merged into a record already waiting in this automation": "נעצר: הרשומה מוזגה לרשומה שכבר ממתינה באוטומציה הזו",
  // a button's rule never waits (the person's checks could not hold after a wait)
  "a button automation cannot wait": "אוטומציה של כפתור לא יכולה להמתין. כדאי להסיר את ההמתנה מהאוטומציה",
  // a wait is never recorded in a run a person started (a button, a test run): the rest would run without them
  "a wait does not run in a run a person started": "נעצר בהמתנה: הרצה שאדם הפעיל (כפתור או בדיקה) לא ממתינה, כי ההמשך היה רץ בלעדיו",
  // a button rule runs only from a button (a person)
  "a button automation runs only from a button": "לא הופעלה: אוטומציה של כפתור רצה רק כשמישהו לוחץ על הכפתור",
  // AUT-14: an AI step (app.automation_ai_step)
  "an AI step runs on a lead, a contact or a deal": "צעד AI רץ רק על ליד, איש קשר או עסקה",
  "the AI step is not valid": "צעד ה-AI לא תקין. כדאי לערוך את האוטומציה",
  "the AI step's field does not fit": "השדה שנבחר לצעד ה-AI נמחק, הוסתר או כבר לא מתאים",
};

/**
 * Warnings the engine no longer writes, kept in STEP_WARNINGS so runs logged before still read in Hebrew. AUT-02 (owner's
 * answer (ב), 26 October 2026): a create_quote step's chosen owner is only a fallback for the record's owner.
 */
export const RETIRED_STEP_WARNINGS: readonly string[] = ["the chosen owner is not usable, the quote has no owner"];

/** A step that ran but with something missing (RVW-9: a "not relevant" move without a reason). */
export const STEP_WARNINGS: Record<string, string> = {
  "no reason is set": "בוצע בלי סיבה: לאוטומציה לא נבחרה סיבה",
  "the reason no longer exists": "בוצע בלי סיבה: הסיבה שנבחרה כבר לא ברשימה",
  "the business-day offset is invalid": "המשימה נוצרה בלי מועד: מספר ימי העסקים לא תקין",
  // HEB-08: an automation gave the lead to someone away with no deputy
  "the owner is away, the lead has no owner": "האחראי נעדר, הליד נכנס בלי אחראי",
  // HEB-08 (owner, 14 October 2026): the lead had an owner and keeps it; {name} = that owner
  "the requested owner is away, the lead stays with its owner": "האחראי המבוקש נעדר, הליד נשאר אצל {name}",
  // DEAL-08 follow-up: a line of the source deal the rules no longer let in
  "some lines were not copied": "העסקה נוצרה בלי חלק מהשורות: מוצר שכבר לא מוצע או תכונה שאינה בחבילה",
  // AUT-01 part B: a relative date the engine could not work out; the field was left as it was
  "the relative date is invalid": "השדה לא עודכן: לא ניתן לחשב את התאריך היחסי",
  // AUT-02 (rest): template lines the rules no longer let in (a product no longer offered, a feature not in the plan); {count}
  "some template lines were skipped": "הצעת המחיר נוצרה בלי {count}: מוצר שכבר לא מוצע או תכונה שאינה בחבילה",
  // AUT-02 follow-up (owner, 26 October 2026): the quote's owner and a customer on hold (COL-05). Since the owner's answer (ב)
  // the engine writes only the second (neither the record's owner nor the step's fallback is usable); the first stays for
  // the runs logged before it.
  "the chosen owner is not usable, the quote has no owner": "הצעת המחיר נוצרה בלי אחראי: המשתמש שנבחר לא פעיל או צופה בלבד",
  "the record owner is not usable, the quote has no owner": "הצעת המחיר נוצרה בלי אחראי: לרשומה אין אחראי פעיל, ואין גיבוי פעיל שנבחר בצעד",
  // AUT-02 (rest): a create_project step
  "the record owner is not usable, the project has no owner": "הפרויקט נוצר בלי אחראי: לרשומה אין אחראי פעיל, ואין גיבוי פעיל שנבחר בצעד",
  "a project from this rule already exists for this record": "לא נוצר פרויקט: האוטומציה הזו כבר יצרה פרויקט לרשומה",
  "the deal is not won, no project was made": "לא נוצר פרויקט: העסקה לא נסגרה בהצלחה",
  "the deal already has a project": "לא נוצר פרויקט: לעסקה כבר יש פרויקט",
  "the customer is on hold": "הצעת המחיר נוצרה, אבל הלקוח מסומן \"לא למכור עד הסדרת חוב\"",
  "the customer's company is on hold": "הצעת המחיר נוצרה, אבל החברה של הלקוח מסומנת \"לא למכור עד הסדרת חוב\"",
  // SEG-02 / DQL-04 (owner, 26 October 2026): an automation fills only an empty first source of a lead or contact
  "the first source is already set": "מקור ראשון כבר קיים",
  // SMS-02 (HEB-09): the SMS was queued while customer sending is paused; it goes out after the resume (or is cancelled after 24 hours)
  // (AUT-08: the email step too)
  "customer sending is paused": "ההודעה ממתינה: השליחה ללקוחות עצורה כרגע",
  // review F4 (lead's interim choice): at most one SMS per rule and record a business day
  "an SMS was already sent today by this rule": "לא נשלח: הכלל הזה כבר שלח היום SMS לרשומה הזו",
  // review (7): a button press counts in the presser's 30 SMS an hour
  "too many SMS this hour by the person who pressed": "לא נשלח: מי שלחץ על הכפתור כבר שלח 30 הודעות SMS בשעה האחרונה",
  // AUT-08: at most one email per rule and record a business day; a button press counts in the presser's 30 emails an hour
  "an email was already sent today by this rule": "לא נשלח: הכלל הזה כבר שלח היום אימייל לרשומה הזו",
  "too many emails this hour by the person who pressed": "לא נשלח: מי שלחץ על הכפתור כבר שלח 30 הודעות אימייל בשעה האחרונה",
  // LNK-05 (owner (416) א): a payment link rule's template became a marketing one after the rule was saved
  "a payment link rule sends a service template only": "לא נשלח: כלל של קישור תשלום שולח רק תבנית שירות, והתבנית כבר לא כזו",
  "a recurring charge rule sends a service template only": "לא נשלח: כלל של חיוב חוזר שנכשל שולח רק תבנית שירות, והתבנית כבר לא כזו",
  // backlog 19: a rule started (in the same chain) by a payment-link or recurring-charge rule sends a service template only
  "a rule started by a payment rule sends a service template only": "לא נשלח: הכלל הופעל בשרשרת מכלל של תשלום שנכשל, ולכן שולח רק תבנית שירות",
  // (821) א: at most one WhatsApp per rule and record a business day; a button press counts in the presser's 60 an hour
  "a WhatsApp was already sent today by this rule": "לא נשלח: הכלל הזה כבר שלח היום WhatsApp לרשומה הזו",
  // owner (896) ב: a collection WhatsApp step while the customer has no open debt
  "the customer has no open debt": "לא נשלח: אין ללקוח חוב פתוח, ולכן הודעת הגבייה לא נשלחה",
  "too many WhatsApp messages this hour by the person who pressed": "לא נשלח: מי שלחץ על הכפתור כבר שלח 60 הודעות WhatsApp בשעה האחרונה",
  // DOC-18: an open task to issue the same document on the same record already waits
  "an open task to prepare this document already exists": "לא נוצרה משימה: כבר יש משימה פתוחה להפקת המסמך הזה ברשומה",
  // AUT-12: the explicit "run another automation" step
  "the automation to run did not run: its conditions do not hold": "האוטומציה שנבחרה לא רצה: הרשומה לא עומדת בתנאים שלה",
  "the automation to run had steps that failed": "האוטומציה שנבחרה רצה, אבל חלק מהפעולות שלה נכשלו. הפרטים ביומן שלה",
  // owner (591) ב: an automation in this chain is not run again; (582) ב: past depth 3 the step stops (the owners hear)
  // AUT-10: the rule the step ran stopped at its wait (a run a person started never waits)
  "the automation to run stopped at a wait": "האוטומציה שנבחרה נעצרה בהמתנה: הרצה שאדם הפעיל לא ממתינה",
  "the automation to run is already in this chain": "האוטומציה שנבחרה כבר רצה בשרשרת הזו, ולכן לא הופעלה שוב",
  "automation chain too deep": "לא הופעלה: שרשרת האוטומציות הגיעה ל-3 אוטומציות זו אחר זו",
  // AUT-14: an AI step that queued nothing
  "AI is switched off in this business": "לא נשלח ל-AI: ה-AI כבוי בעסק",
  "AI is not open yet": "לא נשלח ל-AI: יכולות ה-AI עוד לא נפתחו",
  "the business cannot write": "לא נשלח ל-AI: העסק לקריאה בלבד",
  "sensitive mode is on in this business": "לא נשלח ל-AI: מצב רגיש פעיל בעסק",
  "the AI service was not available in the last day": "לא נשלח ל-AI: שירות ה-AI לא היה זמין ביממה האחרונה",
  // AUT-14 (719) ב: a step after an AI step in a run with a session (a button press, a test run) never runs
  "runs only in an automatic run, after the AI result": "רץ רק בהפעלה אוטומטית, אחרי תוצאת ה-AI",
  "the AI credits of automations are used up": "לא נשלח ל-AI: קרדיטי ה-AI של האוטומציות לחודש נוצלו",
  "the AI step was already queued in this run": "צעד ה-AI כבר נשלח בהרצה הזו",
  // AUT-09: the loop guard (an untried call of the same rule, record and destination still waits) and the hourly cap per
  // rule and record (a rule and its receiver feeding each other); neither queues anything
  "a call to this destination is already waiting": "לא נשלח שוב: שליחה קודמת של הכלל הזה ל-webhook על הרשומה הזו עדיין ממתינה",
  "too many calls for this record": "לא נשלח: הכלל הזה כבר שלח 10 פעמים בשעה האחרונה ל-webhook על הרשומה הזו",
};

/** "שורה אחת" / "3 שורות" / "חלק מהשורות" (no count). */
function linesText(count?: number): string {
  if (count === undefined || !Number.isInteger(count) || count < 1) return "חלק מהשורות";
  return count === 1 ? "שורה אחת" : `${count} שורות`;
}

/**
 * The Hebrew text of a step warning; `{name}` is filled from the step's `warning_name`, `{count}` from its
 * `warning_count` (AUT-02: template lines left out).
 */
export function stepWarningText(warning: string, name?: string, count?: number): string {
  const text = STEP_WARNINGS[warning];
  if (!text) {
    return warning;
  }
  const who = name?.trim() || "האחראי הנוכחי";
  return text.replace("{name}", () => who).replace("{count}", () => linesText(count));
}

/**
 * Every warning of a step, in Hebrew: a create_quote step lists them all in `warnings` (AUT-02 follow-up); any other step
 * has at most one, in `warning`.
 */
export function stepWarningTexts(step: { warning?: string; warnings?: string[]; warningName?: string; warningCount?: number }): string[] {
  const keys = step.warnings && step.warnings.length > 0 ? step.warnings : step.warning ? [step.warning] : [];
  return keys.map((key) => stepWarningText(key, step.warningName, step.warningCount));
}

/** AUT-06: the most retries of a run's failed steps (the engine's app.retry_automation_run, 3 after the first attempt). */
export const MAX_STEP_RETRIES = 3;

const RETRY_NOTES: Record<string, string> = {
  rule_changed: "לא ננסה שוב: האוטומציה נערכה או נמחקה מאז ההרצה.",
  rule_off: "לא ננסה שוב: האוטומציה כבויה.",
  record_gone: "לא ננסה שוב: הרשומה נמחקה או בסל המחזור.",
  conditions: "לא ננסה שוב: הרשומה כבר לא עומדת בתנאים של האוטומציה.",
  error: "לא ננסה שוב: הניסיונות החוזרים נכשלו בשגיאה.",
  // the owner's wording, 21 October 2026
  event_changed: "לא רץ: האירוע השתנה",
  org_closed: "לא רץ: העסק סגור",
  // AUT-04 review: the rule's trigger needs a plan flag the business no longer has
  feature_off: "לא רץ: לא כלול בתוכנית",
};

/** AUT-07: the engine's error of a run skipped because the plan's monthly runs are used up. */
export const RUN_QUOTA_ERROR = "the monthly automation runs of the plan are used up";

/** AUT-07 (7.2): the run log's short label of a run skipped by the monthly quota, or null for any other run. */
export function quotaSkipLabel(run: { status: string; steps: Array<{ error?: string | null }> }): string | null {
  return run.status === "skipped" && run.steps.some((step) => step.error === RUN_QUOTA_ERROR) ? "לא רץ: מכסה" : null;
}

/**
 * AUT-06: one line about a run's retries for the run log, or null when there is nothing to say.
 * `when` is the next retry's time, already formatted for the business.
 */
export function retryLine(run: { retryCount: number; nextRetryAt: string | null; retryNote: string | null }, when: string | null): string | null {
  if (run.retryNote) return RETRY_NOTES[run.retryNote] ?? null;
  if (run.nextRetryAt && when) {
    return `הצעדים שנכשלו ינוסו שוב ב-${when} (ניסיון חוזר ${run.retryCount + 1} מתוך ${MAX_STEP_RETRIES}).`;
  }
  if (run.retryCount > 0) {
    return run.retryCount === 1 ? "הצעדים שנכשלו נוסו שוב פעם אחת." : `הצעדים שנכשלו נוסו שוב ${run.retryCount} פעמים.`;
  }
  return null;
}
