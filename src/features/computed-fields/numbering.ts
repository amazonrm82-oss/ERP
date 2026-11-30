// FLD-12 (owner (540) ב): a numbering run of existing records (public.computed_numbering_status), parsed, and what the
// screen says about it.

export type NumberingRun = {
  fieldId: string;
  status: "queued" | "running" | "done";
  total: number;
  done: number;
  // review 4: records whose write failed (skipped, never retried)
  skipped: number;
  finishedAt: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseNumberingRuns(data: unknown): NumberingRun[] {
  if (!Array.isArray(data)) return [];
  const out: NumberingRun[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const r = row as Record<string, unknown>;
    if (typeof r.field_id !== "string" || !UUID.test(r.field_id)) continue;
    if (r.status !== "queued" && r.status !== "running" && r.status !== "done") continue;
    if (typeof r.total !== "number" || typeof r.done !== "number" || !Number.isInteger(r.total) || !Number.isInteger(r.done)) continue;
    const total = Math.max(r.total, 0);
    out.push({
      fieldId: r.field_id,
      status: r.status,
      total,
      done: Math.min(Math.max(r.done, 0), total),
      skipped: typeof r.skipped === "number" && Number.isInteger(r.skipped) ? Math.max(r.skipped, 0) : 0,
      finishedAt: typeof r.finished_at === "string" ? r.finished_at : null,
    });
  }
  return out;
}

const count = (n: number) => n.toLocaleString("he-IL");

/** What the screen says about a run. */
export function numberingText(run: NumberingRun): string {
  if (run.status === "done") {
    if (run.done >= run.total) return `הרשומות הקיימות מוספרו (${count(run.total)}).`;
    // review 6: say what really happened, never that every record got a number
    const failed = run.skipped > 0 ? ` ${count(run.skipped)} לא מוספרו בגלל שגיאה.` : "";
    // delta review C: the rest only when there is a rest
    const rest = run.total - run.done - run.skipped > 0 ? " השאר נמחקו בינתיים או היו תפוסות בזמן המספור." : "";
    return `מוספרו ${count(run.done)} מתוך ${count(run.total)} רשומות קיימות.${failed}${rest}`;
  }
  if (run.done === 0) return `ממתין למספור ${count(run.total)} רשומות קיימות.`;
  return `ממספר רשומות קיימות: ${count(run.done)} מתוך ${count(run.total)}.`;
}

/** The note on a new running number field (owner (540) ב, (547) ב: the owner or an admin creates it). */
export const AUTONUMBER_EXISTING_NOTE = "גם הרשומות הקיימות ממוספרות פעם אחת ברקע, לפי תאריך היצירה.";
