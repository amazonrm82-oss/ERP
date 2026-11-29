// BRN-01: branches (display only, no rights). Pure rules shared by the settings page, the record forms and the lists.
// The database holds the same limits (migration branches): name 1..80 one line, address <= 300, phone <= 30, 50 per
// business, CAP-09's working hours.

export const BRANCHES_MAX = 50;
export const BRANCH_NAME_MAX = 80;
export const BRANCH_ADDRESS_MAX = 300;
export const BRANCH_PHONE_MAX = 30;

export type Branch = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  workingHours: unknown;
  contactUserId: string | null;
  isActive: boolean;
};

export type BranchOption = { id: string; name: string; isActive: boolean };

// a control character (a line break included): the database refuses them in a name, an address and a phone
const CONTROL = /[\u0000-\u001f\u007f]/;

export type BranchText = { ok: true; value: string | null } | { ok: false; message: string };

/** A branch's name: trimmed, 1..80, one line. */
export function cleanBranchName(raw: unknown): BranchText {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return { ok: false, message: "יש לכתוב שם לסניף." };
  if (value.length > BRANCH_NAME_MAX) return { ok: false, message: `שם הסניף ארוך מדי (עד ${BRANCH_NAME_MAX} תווים).` };
  if (CONTROL.test(value)) return { ok: false, message: "שם הסניף צריך להיות בשורה אחת." };
  return { ok: true, value };
}

/** An optional one-line text (address, phone); "" = none. */
export function cleanBranchText(raw: unknown, max: number, label: string): BranchText {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return { ok: true, value: null };
  if (value.length > max) return { ok: false, message: `${label} ארוך מדי (עד ${max} תווים).` };
  if (CONTROL.test(value)) return { ok: false, message: `${label} צריך להיות בשורה אחת.` };
  return { ok: true, value };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The branch a record form sends, as a column to write. Written only when the form has the field (a form shows it only
 * while the plan holds `branches` and the business has a branch), so a form without it never clears a stored branch.
 * "" = no branch. The database judges the pick (an active branch of the business, the plan key).
 */
export function branchFromForm(
  formData: FormData,
): { ok: true; patch: { branch_id?: string | null } } | { ok: false; message: string } {
  if (!formData.has("branch_id")) return { ok: true, patch: {} };
  const raw = formData.get("branch_id");
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return { ok: true, patch: { branch_id: null } };
  if (!UUID.test(value)) return { ok: false, message: "הסניף שנבחר אינו ברשימה." };
  return { ok: true, patch: { branch_id: value.toLowerCase() } };
}

/**
 * The choices of a record's branch field: the active branches, and the record's own branch when it is switched off (so
 * the form shows it and keeps it), marked "(כבוי)".
 */
export function branchChoices(options: readonly BranchOption[], current: string | null): Array<{ value: string; label: string }> {
  return options
    .filter((option) => option.isActive || option.id === current)
    .map((option) => ({ value: option.id, label: option.isActive ? option.name : `${option.name} (כבוי)` }));
}

/**
 * A branch's weekly hours as lines for the settings list ("ראשון: 09:00-13:00, 16:00-19:00"); empty for none. Takes the
 * parsed CAP-09 hours (readWorkingHours), in the week's order.
 */
export function hoursLines(
  hours: Partial<Record<string, Array<{ start: string; end: string }>>> | null,
  weekdays: ReadonlyArray<{ key: string; label: string }>,
): string[] {
  if (!hours) return [];
  return weekdays
    .filter((day) => (hours[day.key]?.length ?? 0) > 0)
    .map((day) => `${day.label}: ${(hours[day.key] ?? []).map((range) => `${range.start}-${range.end}`).join(", ")}`);
}

/** The name a list or card shows for a stored branch; null for none or an unknown id. */
export function branchName(options: readonly BranchOption[], id: string | null | undefined): string | null {
  if (!id) return null;
  return options.find((option) => option.id === id)?.name ?? null;
}
