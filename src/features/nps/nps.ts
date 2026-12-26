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

export type NpsSummary = { allowed: boolean; score: number | null; respondedOn: string | null; count: number; due: boolean };

/** public.nps_contact_summary's answer, read defensively. */
export function parseNpsSummary(value: unknown): NpsSummary {
  const v = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    allowed: v.allowed === true,
    score: typeof v.score === "number" ? v.score : null,
    respondedOn: typeof v.responded_on === "string" ? v.responded_on : null,
    count: typeof v.count === "number" ? v.count : 0,
    due: v.due === true,
  };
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
