import { variableProblem } from "@/features/whatsapp/cloud/templates";

export const RECORD_WHATSAPP_KINDS = ["lead", "contact", "deal"] as const;
export type RecordWhatsAppKind = (typeof RECORD_WHATSAPP_KINDS)[number];

/** The dialog's line about the customer's 24-hour window. */
export function windowText(until: Date | null, open: boolean, timeZone: string): string {
  if (!open || !until) return "מחוץ לחלון: רק תבנית מאושרת";
  const at = new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone }).format(until);
  return `החלון פתוח עד ${at}`;
}

const VARIABLE_TEXT: Record<NonNullable<ReturnType<typeof variableProblem>>, string> = {
  empty: "חסר ערך",
  too_long: "עד 1,000 תווים",
  line_break: "בלי ירידת שורה",
  spaces: "בלי ארבעה רווחים ברצף",
};

/** What is wrong with one value of a template, for its field (null = fine). */
export function variableText(value: string): string | null {
  const problem = variableProblem(value);
  return problem ? VARIABLE_TEXT[problem] : null;
}

export function queuedWhatsAppMessage(paused: boolean): string {
  return paused
    ? "ההודעה נכנסה לתור, אבל השליחה ללקוחות עצורה כרגע. היא תצא כשהשליחה תחודש."
    : "ההודעה נכנסה לתור השליחה. היא תופיע בציר הזמן כשתישלח.";
}
