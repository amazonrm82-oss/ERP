import { z } from "zod";

import type { BookingQuestion } from "@/lib/database.types";
import { checkbox, optionalId, optionalText, requiredId, requiredText } from "@/lib/validation";

// CAL-10: a booking page's settings, as the settings form sends them. The database checks the same rules again
// (booking_pages constraints and app.booking_pages_check).

export const BOOKING_TITLE_MAX = 120;
export const BOOKING_INTRO_MAX = 1000;
export const BOOKING_QUESTIONS_MAX = 10;
export const BOOKING_QUESTION_MAX = 200;
export const BOOKING_ANSWER_MAX = 1000;

export const MIN_NOTICE_OPTIONS = [
  { value: "0", label: "בלי הגבלה" },
  { value: "60", label: "שעה לפני" },
  { value: "120", label: "שעתיים לפני" },
  { value: "240", label: "4 שעות לפני" },
  { value: "720", label: "12 שעות לפני" },
  { value: "1440", label: "יום לפני" },
  { value: "2880", label: "יומיים לפני" },
] as const;
export const DEFAULT_MIN_NOTICE = "120";

// CAL-10b: up to when the customer may cancel or change online (booking_pages.cancel_notice_hours, 0..72)
export const CANCEL_NOTICE_OPTIONS = [
  { value: "0", label: "עד תחילת הפגישה" },
  { value: "2", label: "עד שעתיים לפני" },
  { value: "4", label: "עד 4 שעות לפני" },
  { value: "12", label: "עד 12 שעות לפני" },
  { value: "24", label: "עד יום לפני" },
  { value: "48", label: "עד יומיים לפני" },
  { value: "72", label: "עד 3 ימים לפני" },
] as const;
export const DEFAULT_CANCEL_NOTICE = "24";
export const CANCEL_NOTICE_MAX = 72;

export const SLOT_STEP_OPTIONS = [
  { value: "15", label: "כל רבע שעה" },
  { value: "30", label: "כל חצי שעה" },
  { value: "60", label: "כל שעה" },
] as const;
export const DEFAULT_SLOT_STEP = "30";

export const MAX_DAYS_AHEAD_MIN = 1;
export const MAX_DAYS_AHEAD_MAX = 365;
export const DEFAULT_MAX_DAYS_AHEAD = 30;

export const BOOKING_FIELD_NAMES = [
  "user_id",
  "team_id",
  "title",
  "intro",
  "meeting_type_id",
  "source_id",
  "min_notice_minutes",
  "max_days_ahead",
  "slot_step_minutes",
  "cancel_notice_hours",
  "is_active",
] as const;

// CAL-16: the deposit field, in shekels (0 decimals or 2); empty = none. 1 ₪ .. 100,000 ₪ (booking_pages_deposit_range)
export const DEPOSIT_MIN_AGOROT = 100;
export const DEPOSIT_MAX_AGOROT = 10_000_000;

/** CAL-16: "150" or "150.50" shekels as agorot; "" = null; anything else (or out of range) = undefined. */
export function depositAgorotFrom(value: unknown): number | null | undefined {
  const text = typeof value === "string" ? value.trim().replace(/,/g, "") : "";
  if (text === "") return null;
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return undefined;
  const agorot = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return agorot >= DEPOSIT_MIN_AGOROT && agorot <= DEPOSIT_MAX_AGOROT ? agorot : undefined;
}

/** CAL-16 (owner (960) ב): hours after the booking until an unpaid deposit cancels it (mirrors booking_pages_deposit_cancel_hours_range). */
export const DEPOSIT_CANCEL_HOURS_MIN = 1;
export const DEPOSIT_CANCEL_HOURS_MAX = 168;
export const DEPOSIT_CANCEL_HOURS_DEFAULT = 24;

/** The form's hours: empty = the default (24); a whole number 1..168; anything else = undefined (refused). */
export function depositCancelHoursFrom(value: unknown): number | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return DEPOSIT_CANCEL_HOURS_DEFAULT;
  if (!/^\d{1,3}$/.test(text)) return undefined;
  const hours = Number(text);
  return hours >= DEPOSIT_CANCEL_HOURS_MIN && hours <= DEPOSIT_CANCEL_HOURS_MAX ? hours : undefined;
}

const fromList = <T extends readonly { value: string }[]>(options: T, fallback: string, message: string) =>
  z
    .preprocess((value) => (typeof value === "string" && value !== "" ? value : fallback), z.enum(options.map((o) => o.value) as [string, ...string[]], { error: message }))
    .transform(Number);

export const bookingPageSchema = z.object({
  // absent for a member (their own page); an admin may pick the rep
  user_id: optionalId,
  // CAL-15: a new team page (owners, admins and the team's manager); a page never changes kind
  team_id: optionalId,
  title: requiredText(BOOKING_TITLE_MAX, "יש לכתוב כותרת לדף.", `הכותרת ארוכה מדי (עד ${BOOKING_TITLE_MAX} תווים).`),
  intro: optionalText(BOOKING_INTRO_MAX, `ההסבר ארוך מדי (עד ${BOOKING_INTRO_MAX} תווים).`),
  meeting_type_id: requiredId("יש לבחור סוג פגישה."),
  source_id: optionalId,
  min_notice_minutes: fromList(MIN_NOTICE_OPTIONS, DEFAULT_MIN_NOTICE, "יש לבחור כמה זמן מראש."),
  max_days_ahead: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() : ""),
    z
      .string()
      .regex(/^\d+$/, { error: "יש להזין מספר ימים שלם." })
      .transform(Number)
      .pipe(
        z
          .number()
          .min(MAX_DAYS_AHEAD_MIN, { error: `לפחות ${MAX_DAYS_AHEAD_MIN} יום.` })
          .max(MAX_DAYS_AHEAD_MAX, { error: `עד ${MAX_DAYS_AHEAD_MAX} ימים.` }),
      ),
  ),
  slot_step_minutes: fromList(SLOT_STEP_OPTIONS, DEFAULT_SLOT_STEP, "יש לבחור כל כמה זמן מתחיל תור."),
  cancel_notice_hours: fromList(CANCEL_NOTICE_OPTIONS, DEFAULT_CANCEL_NOTICE, "יש לבחור עד מתי אפשר לבטל."),
  is_active: checkbox,
});

export type BookingPageInput = z.infer<typeof bookingPageSchema>;

/**
 * The questions from the form: rows `question_<n>` (text) and `question_required_<n>` (checkbox), n = 0..9; an
 * empty row is skipped. Each keeps its id (`question_id_<n>`, stable across edits so answers stay matched) or gets a
 * new one. Returns an error message for the first bad row.
 */
export function questionsFromForm(formData: FormData, newId: () => string): { ok: true; questions: BookingQuestion[] } | { ok: false; message: string } {
  const questions: BookingQuestion[] = [];
  for (let n = 0; n < BOOKING_QUESTIONS_MAX; n++) {
    const label = String(formData.get(`question_${n}`) ?? "").trim();
    if (label === "") continue;
    if (label.length > BOOKING_QUESTION_MAX) {
      return { ok: false, message: `שאלה ארוכה מדי (עד ${BOOKING_QUESTION_MAX} תווים).` };
    }
    const sent = String(formData.get(`question_id_${n}`) ?? "");
    const id = /^[a-z0-9_-]{1,40}$/.test(sent) && !questions.some((q) => q.id === sent) ? sent : newId();
    questions.push({ id, label, required: formData.get(`question_required_${n}`) === "on" });
  }
  return { ok: true, questions };
}

/** A stored questions value as a list (anything else reads as none). */
export function readQuestions(value: unknown): BookingQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (q): q is BookingQuestion =>
      typeof q === "object" && q !== null && typeof (q as BookingQuestion).id === "string" && typeof (q as BookingQuestion).label === "string" && typeof (q as BookingQuestion).required === "boolean",
  );
}

/** The minimum notice as a short phrase for the list ("שעתיים לפני"). */
export function minNoticeText(minutes: number): string {
  return MIN_NOTICE_OPTIONS.find((o) => o.value === String(minutes))?.label ?? `${minutes} דקות לפני`;
}

/** CAL-15: a team page holds at most this many reps, the first by user id (app.booking_page_reps). */
export const TEAM_PAGE_MAX_REPS = 25;

/**
 * CAL-15: who of the team counts on a team page, the rule of app.booking_team_reps (the database decides; this only
 * draws the settings screen). Owner (614) ב: decided by the team, not by who made the page. `members` are the members
 * of the team and of every team below it; `roles` the roles of the business's active members; `optedOut` the people who
 * took themselves out of team pages, which counts only while their role is manager. Every active non-viewer counts,
 * managers, owners and admins included. At most 25, the first by user id.
 */
export function teamPageReps(members: string[], roles: Map<string, string>, optedOut: Set<string> = new Set()): string[] {
  const reps = new Set(
    members.filter((id) => roles.has(id) && roles.get(id) !== "viewer" && !(roles.get(id) === "manager" && optedOut.has(id))),
  );
  return [...reps].sort().slice(0, TEAM_PAGE_MAX_REPS);
}
