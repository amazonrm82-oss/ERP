// TKT-01 .. TKT-04: the closed lists of a support ticket and the seeded defaults. The database checks the same values
// (migrations tickets, ticket_targets, ticket_replies_knowledge_base); tests/unit/tickets.test.ts reads them and compares.

export const TICKET_STATUSES = ["new", "open", "waiting", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  new: "חדשה",
  open: "בטיפול",
  waiting: "ממתינה ללקוח",
  resolved: "נפתרה",
  closed: "סגורה",
};

/** Statuses the escalation sweep and the "open" list count. */
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = ["new", "open", "waiting"];

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = {
  low: "נמוכה",
  normal: "רגילה",
  high: "גבוהה",
  urgent: "דחופה",
};

export const TICKET_CHANNELS = ["phone", "email", "whatsapp", "in_person", "web", "other"] as const;
export type TicketChannel = (typeof TICKET_CHANNELS)[number];

export const TICKET_CHANNEL_LABELS: Record<TicketChannel, string> = {
  phone: "טלפון",
  email: "אימייל",
  whatsapp: "WhatsApp",
  in_person: "פגישה",
  web: "אתר",
  other: "אחר",
};

/** app.seed_ticket_categories (DRAFT wording). */
export const DEFAULT_TICKET_CATEGORIES = ["שאלה כללית", "תקלה", "חיוב ותשלום", "בקשה לשינוי"] as const;

/** app.seed_ticket_targets: working minutes per priority (DRAFT values; null = no target). */
export const DEFAULT_TICKET_TARGETS: Record<TicketPriority, { response: number | null; resolve: number | null }> = {
  urgent: { response: 60, resolve: 480 },
  high: { response: 240, resolve: 1440 },
  normal: { response: 480, resolve: 2880 },
  low: { response: 1440, resolve: 7200 },
};

/** app.seed_ticket_canned_replies (DRAFT wording). */
export const DEFAULT_CANNED_REPLIES = [
  { name: "קיבלנו את הפנייה", body: "שלום, קיבלנו את הפנייה שלך ואנחנו מטפלים בה. נחזור אליך בהקדם." },
  { name: "צריך עוד פרטים", body: "שלום, כדי שנוכל לעזור נשמח לעוד כמה פרטים. אפשר לענות להודעה הזו." },
  { name: "הפנייה טופלה", body: "שלום, הפנייה שלך טופלה. אם משהו עדיין לא מסתדר, אפשר לפנות אלינו שוב." },
] as const;

/** app.seed_kb_categories (DRAFT wording). */
export const DEFAULT_KB_CATEGORIES = ["שאלות נפוצות", "נהלים", "מדריכים"] as const;

export const isTicketStatus = (value: unknown): value is TicketStatus => TICKET_STATUSES.includes(value as TicketStatus);
export const isTicketPriority = (value: unknown): value is TicketPriority => TICKET_PRIORITIES.includes(value as TicketPriority);

/** A target in working minutes as short Hebrew ("שעת עבודה", "8 שעות עבודה"). */
export function targetText(minutes: number | null): string {
  if (minutes === null) return "בלי יעד";
  if (minutes < 60) return `${minutes} דקות`;
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "שעת עבודה" : `${hours} שעות עבודה`;
  }
  return `${Math.floor(minutes / 60)} שעות ו-${minutes % 60} דקות עבודה`;
}

export type DueState = "none" | "met" | "missed" | "late" | "due" | "paused";

/**
 * Where a ticket stands against one target: met / missed (answered after the due time) once done; late (past due, not
 * done) or due (still in time) while open. Owner (944) ב: while the ticket waits for the customer its clock is stopped, so
 * it is judged at the moment the wait began (late, or paused). The same rule as public.report_tickets and
 * app.escalate_tickets.
 */
export function dueState(due: string | null, doneAt: string | null, now: Date = new Date(), waitingSince: string | null = null): DueState {
  if (!due) return "none";
  const dueTime = Date.parse(due);
  if (doneAt) return Date.parse(doneAt) <= dueTime ? "met" : "missed";
  if (waitingSince) return dueTime <= Math.min(Date.parse(waitingSince), now.getTime()) ? "late" : "paused";
  return dueTime <= now.getTime() ? "late" : "due";
}

export const DUE_STATE_LABELS: Record<DueState, string> = {
  none: "בלי יעד",
  met: "עמדה ביעד",
  missed: "חרגה מהיעד",
  late: "באיחור",
  due: "בזמן",
  paused: "השעון עצור",
};
