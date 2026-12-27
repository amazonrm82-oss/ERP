import { z } from "zod";

/** PKG-05: a class's capacity (mirrors meetings_capacity_range). */
export const CAPACITY_MIN = 2;
export const CAPACITY_MAX = 500;

export const ENROLLMENT_STATUSES = ["enrolled", "waitlisted", "cancelled"] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];
export const ENROLLMENT_STATUS_LABELS: Record<EnrollmentStatus, string> = { enrolled: "רשום", waitlisted: "ברשימת המתנה", cancelled: "ביטל" };

export const ATTENDANCES = ["attended", "absent"] as const;
export type Attendance = (typeof ATTENDANCES)[number];
export const ATTENDANCE_LABELS: Record<Attendance, string> = { attended: "הגיע", absent: "לא הגיע" };

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "שעה לא תקינה");

export const CLASS_FIELD_NAMES = ["title", "meeting_type_id", "date", "start_time", "end_time", "capacity", "location", "weeks"] as const;

/** PKG-05 (964) ב: a class may repeat weekly; the series copies the capacity to every meeting (1 = one meeting). */
export const CLASS_WEEKS_MAX = 52;

export const classSchema = z
  .object({
    title: z.string().trim().min(1, "צריך שם לשיעור").max(200, "עד 200 תווים"),
    meeting_type_id: z.union([z.literal(""), z.string().uuid()]).transform((v) => (v === "" ? null : v)),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "תאריך לא תקין"),
    start_time: time,
    end_time: time,
    capacity: z.coerce
      .number({ message: `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}` })
      .int("מספר שלם")
      .min(CAPACITY_MIN, `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}`)
      .max(CAPACITY_MAX, `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}`),
    location: z.string().trim().max(500, "עד 500 תווים").optional().transform((v) => (v ? v : null)),
    weeks: z.preprocess(
      (v) => (v === "" || v === undefined || v === null ? 1 : v),
      z.coerce
        .number({ message: `מספר מפגשים בין 1 ל-${CLASS_WEEKS_MAX}` })
        .int("מספר שלם")
        .min(1, `מספר מפגשים בין 1 ל-${CLASS_WEEKS_MAX}`)
        .max(CLASS_WEEKS_MAX, `מספר מפגשים בין 1 ל-${CLASS_WEEKS_MAX}`),
    ),
  })
  .refine((v) => v.end_time > v.start_time, { path: ["end_time"], message: "השיעור צריך להיגמר אחרי שהוא מתחיל" });

export const capacitySchema = z.object({
  capacity: z.coerce
    .number({ message: `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}` })
    .int("מספר שלם")
    .min(CAPACITY_MIN, `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}`)
    .max(CAPACITY_MAX, `מספר משתתפים בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}`),
});

/** How full a class is, in words ("8 מתוך 10 · 2 ממתינים"). */
export function fillText(enrolled: number, capacity: number, waiting: number): string {
  const base = `${enrolled} מתוך ${capacity}`;
  if (waiting === 0) return base;
  return `${base} · ${waiting === 1 ? "ממתין אחד" : `${waiting} ממתינים`}`;
}
