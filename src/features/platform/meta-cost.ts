import { z } from "zod";

// Backlog 24: the quarterly reminder to re-check Meta's WhatsApp cost on /admin/costs. The database decides the quarter
// (Asia/Jerusalem) and whether it was marked; this file reads and words it. Pure, unit tested.

const reviewSchema = z.object({
  quarter: z.string().regex(/^\d{4}-(01|04|07|10)-01$/),
  checked: z.boolean(),
  checked_at: z.string().nullable(),
});
export type MetaCostReview = z.infer<typeof reviewSchema>;

/** The answer of public.platform_meta_cost_review; a shape it does not know throws (FXC-12). */
export function parseMetaCostReview(raw: unknown): MetaCostReview {
  return reviewSchema.parse(raw);
}

const QUARTER_MONTHS: Record<string, string> = { "01": "ינואר עד מרץ", "04": "אפריל עד יוני", "07": "יולי עד ספטמבר", "10": "אוקטובר עד דצמבר" };

/** "אוקטובר עד דצמבר 2026" for the quarter that starts 2026-10-01. */
export function quarterLabel(quarter: string): string {
  const [year, month] = quarter.split("-");
  return `${QUARTER_MONTHS[month] ?? month} ${year}`;
}

export const META_COST_REMINDER_TEXT =
  "בתחילת כל רבעון בודקים שוב כמה Meta גובה על הודעת WhatsApp לפי סוג, ומעדכנים את עלות Meta במחירי ארנק WhatsApp אם השתנתה.";
