import type { MergeValues } from "./fields";

// HEB-07: the values the system writes in words, put into English for an English template (= app.message_values_english,
// migration _customer_locale_templates.sql; the email and SMS composers call it for a template whose locale is 'en'). The
// screens' previews use this mirror so an English template is shown as it goes out. Shared fixture
// tests/unit/fixtures/message-values-english.json, read by tests/unit/message-values-english.test.ts and
// tests/db/546-message-values-english.test.ts: change the two together.

const WEEKDAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const WEEKDAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];
const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
// in this order: a longer label before the label it starts with
const LABELS = ["הצעת מחיר", "חשבונית מס/קבלה", "חשבונית מס", "חשבונית זיכוי", "חשבונית עסקה", "קבלה", "יתרת פתיחה", "מסמך"];
const LABELS_EN = ["Quote", "Tax invoice/receipt", "Tax invoice", "Credit invoice", "Proforma invoice", "Receipt", "Opening balance", "Document"];

// dates as app.sms_hebrew_date writes them: "יום ראשון, 15 בנובמבר" or "15 בנובמבר 2026"
const DATE = /^(?:יום ([^ ,]+), )?([0-9]{1,2}) ב([^ ]+)(?: ([0-9]{4}))?$/u;
const DATE_KEYS = ["תאריך", "תוקף", "מועד תשלום"];
const ENTRIES = /^נשארו ([0-9]+) כניסות$/u;

/** = app.message_values_english(values): keys are the merge fields' names without braces; anything else is left as it is. */
export function messageValuesEnglish(values: Readonly<Record<string, unknown>> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(values ?? {}) };
  for (const key of DATE_KEYS) {
    const text = out[key];
    if (typeof text !== "string") continue;
    const match = DATE.exec(text);
    if (!match) continue;
    const month = MONTHS.indexOf(match[3]);
    const weekday = match[1] === undefined ? -1 : WEEKDAYS.indexOf(match[1]);
    if (month < 0 || (match[1] !== undefined && weekday < 0)) continue;
    out[key] = `${weekday >= 0 ? `${WEEKDAYS_EN[weekday]}, ` : ""}${match[2]} ${MONTHS_EN[month]}${match[4] !== undefined ? ` ${match[4]}` : ""}`;
  }
  const entries = out["כניסות"];
  if (typeof entries === "string") {
    const match = ENTRIES.exec(entries);
    out["כניסות"] =
      entries === "לא נשארו כניסות" ? "no entries left" : entries === "נשארה כניסה אחת" ? "1 entry left" : match ? `${match[1]} entries left` : entries;
  }
  const document = out["מסמך"];
  if (typeof document === "string") {
    const i = LABELS.findIndex((label) => document === label || document.startsWith(`${label} `));
    if (i >= 0) out["מסמך"] = LABELS_EN[i] + document.slice(LABELS[i].length);
  }
  return out;
}

// the preview's values that the database rule reads, by merge field name
const KEYED: ReadonlyArray<[keyof MergeValues, string]> = [
  ["date", "תאריך"],
  ["validUntil", "תוקף"],
  ["dueDate", "מועד תשלום"],
  ["entriesLeft", "כניסות"],
  ["document", "מסמך"],
];

/** A preview's values for an English template: those the system writes in words, in English (as the composers do). */
export function mergeValuesEnglish(values: MergeValues): MergeValues {
  const named: Record<string, unknown> = {};
  for (const [key, name] of KEYED) if (key in values) named[name] = values[key];
  const english = messageValuesEnglish(named);
  const out: MergeValues = { ...values };
  for (const [key, name] of KEYED) if (key in values) (out as Record<string, unknown>)[key] = english[name];
  return out;
}

/** The values a preview fills a template with: English for an English template (the composers' rule), else as they are. */
export function previewValues(values: MergeValues, templateLocale: string | null | undefined): MergeValues {
  return templateLocale === "en" ? mergeValuesEnglish(values) : values;
}
