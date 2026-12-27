import { z } from "zod";

// RET-03: the NPS rules the screens share (the database decides the same in public.nps_report).

export const NPS_INTERVAL_MIN = 1;
export const NPS_INTERVAL_MAX = 24;
export const NPS_INTERVAL_DEFAULT = 6;
/** Below this many responses the report shows no NPS number (as the database answers null). */
export const NPS_MIN_RESPONSES = 5;

export type NpsGroup = "promoter" | "passive" | "detractor";

/** 9-10 promoter, 7-8 passive, 0-6 detractor. */
export function npsGroup(score: number): NpsGroup {
  if (score >= 9) return "promoter";
  if (score >= 7) return "passive";
  return "detractor";
}

export const NPS_GROUP_LABELS: Record<NpsGroup, string> = {
  promoter: "ממליצים (9-10)",
  passive: "פסיביים (7-8)",
  detractor: "מלעיזים (0-6)",
};

/** NPS = % promoters - % detractors, whole numbers; null below NPS_MIN_RESPONSES. */
export function npsValue(promoters: number, detractors: number, total: number): number | null {
  if (total < NPS_MIN_RESPONSES) return null;
  return Math.round((100 * (promoters - detractors)) / total);
}

export const npsSettingsSchema = z.object({
  enabled: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
  interval_months: z.coerce
    .number({ error: "יש להזין מספר חודשים." })
    .int({ error: "יש להזין מספר חודשים שלם." })
    .min(NPS_INTERVAL_MIN, { error: `בין ${NPS_INTERVAL_MIN} ל-${NPS_INTERVAL_MAX} חודשים.` })
    .max(NPS_INTERVAL_MAX, { error: `בין ${NPS_INTERVAL_MIN} ל-${NPS_INTERVAL_MAX} חודשים.` }),
});

export const npsScoreSchema = z.object({
  score: z.coerce.number({ error: "יש לבחור ציון." }).int({ error: "יש לבחור ציון." }).min(0, { error: "ציון בין 0 ל-10." }).max(10, { error: "ציון בין 0 ל-10." }),
});

export type NpsSummary = {
  allowed: boolean;
  score: number | null;
  respondedOn: string | null;
  count: number;
  due: boolean;
  /** RET-03 follow-up (owner (976) ב): the latest answer's comment (kept apart from the score), and whether the customer answered on the survey page */
  comment: string | null;
  fromSurvey: boolean;
};

/** public.nps_contact_summary's answer, read defensively. */
export function parseNpsSummary(value: unknown): NpsSummary {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    allowed: v.allowed === true,
    score: typeof v.score === "number" ? v.score : null,
    respondedOn: typeof v.responded_on === "string" ? v.responded_on : null,
    count: typeof v.count === "number" ? v.count : 0,
    due: v.due === true,
    comment: typeof v.comment === "string" && v.comment.trim() !== "" ? v.comment : null,
    fromSurvey: v.source === "survey",
  };
}

/** RET-03 follow-up (owner (923) א, (977) א): the channel a person may choose for the survey; empty = the system picks. */
export const NPS_SURVEY_CHANNELS = ["email", "sms"] as const;
export type NpsSurveyChannel = (typeof NPS_SURVEY_CHANNELS)[number];

export const npsSurveyChannelSchema = z.object({
  channel: z.preprocess((v) => (v === "" || v == null ? null : v), z.enum(NPS_SURVEY_CHANNELS).nullable()),
});

/** public.nps_survey_send's refusals, in the person's words. */
export const NPS_SURVEY_REFUSALS: Record<string, string> = {
  not_found: "הלקוח לא נמצא, או שאין לך גישה אליו.",
  not_permitted: "אין לך הרשאה לשלוח סקר, או שהעסק לא פעיל.",
  feature_off: "סקר ההמלצה לא כלול בחבילה של העסק.",
  rate: "שלחת הרבה סקרים בשעה האחרונה. נסו שוב מאוחר יותר.",
  open: "כבר נשלח ללקוח סקר שעוד מחכה לתשובה.",
  no_address: "אין ללקוח כתובת אימייל או טלפון שאפשר לשלוח אליהם (SMS דורש יתרת הודעות).",
  no_consent: "הלקוח לא נתן הסכמה לקבל דיוור בערוץ הזה, ולכן אי אפשר לשלוח לו סקר.",
  no_template: "אין תבנית פעילה של סקר המלצה לערוץ הזה. אפשר להפעיל אותה בתבניות ההודעה.",
  no_english_template: "הלקוח מעדיף אנגלית ואין תבנית פעילה של הסקר באנגלית. אפשר להוסיף אותה בתבניות ההודעה.",
  business_details: "חסרים כתובת או טלפון של העסק, שחייבים להופיע בהודעה שיווקית. אפשר להוסיף אותם בהגדרות המסמכים.",
  unavailable: "שליחת הודעות בערוץ הזה לא פעילה כרגע. נסו שוב מאוחר יותר.",
};

/** The answer of public.nps_survey_send, read defensively. */
export function npsSurveySendResult(value: unknown): { ok: true; channel: NpsSurveyChannel } | { ok: false; message: string } {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (v.ok === true) return { ok: true, channel: v.channel === "sms" ? "sms" : "email" };
  const reason = typeof v.reason === "string" ? v.reason : "";
  return { ok: false, message: NPS_SURVEY_REFUSALS[reason] ?? "לא הצלחנו לשלוח את הסקר. נסו שוב." };
}

export type NpsReport = {
  allowed: boolean;
  // the caller reads fewer scores than the business holds
  partial: boolean;
  total: number;
  promoters: number;
  passives: number;
  detractors: number;
  average: number | null;
  nps: number | null;
  byMonth: Array<{ month: string; total: number; nps: number | null }>;
};

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v)) ? Number(v) : null);

/** public.nps_report's answer, read defensively. */
export function parseNpsReport(value: unknown): NpsReport {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const months = Array.isArray(v.by_month) ? v.by_month : [];
  return {
    allowed: v.allowed === true,
    partial: v.partial === true,
    total: num(v.total) ?? 0,
    promoters: num(v.promoters) ?? 0,
    passives: num(v.passives) ?? 0,
    detractors: num(v.detractors) ?? 0,
    average: num(v.average),
    nps: num(v.nps),
    byMonth: months
      .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === "object")
      .map((m) => ({ month: String(m.month ?? ""), total: num(m.total) ?? 0, nps: num(m.nps) })),
  };
}
