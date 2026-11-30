// AUT-11 (owner, 30 November 2026, answer (580) א): the last 20 versions of a rule, with "go back to a version".
// public.automation_versions answers them newest first; a restore is an ordinary save of that version
// (public.automation_version_restore), which makes a new version marked "restored from".

/** How many versions are kept per rule (the database removes older ones). */
export const KEPT_VERSIONS = 20;

export type AutomationVersion = {
  versionNo: number;
  name: string;
  triggerType: string;
  triggerConfig: Record<string, unknown>;
  conditions: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  isActive: boolean;
  savedBy: string | null;
  savedAt: string;
  restoredFrom: number | null;
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const objects = (value: unknown) => (Array.isArray(value) ? value.filter(isObject) : []);

/** public.automation_versions' answer -> versions (anything malformed is dropped). */
export function parseVersions(data: unknown): AutomationVersion[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((row): AutomationVersion[] => {
    if (!isObject(row) || typeof row.version_no !== "number" || typeof row.name !== "string" || typeof row.saved_at !== "string") return [];
    return [
      {
        versionNo: row.version_no,
        name: row.name,
        triggerType: typeof row.trigger_type === "string" ? row.trigger_type : "",
        triggerConfig: isObject(row.trigger_config) ? row.trigger_config : {},
        conditions: objects(row.conditions),
        actions: objects(row.actions),
        isActive: row.is_active === true,
        savedBy: typeof row.saved_by === "string" ? row.saved_by : null,
        savedAt: row.saved_at,
        restoredFrom: typeof row.restored_from === "number" ? row.restored_from : null,
      },
    ];
  });
}

/** Who saved a version; an unknown saver (a server write, a person who left) reads "המערכת". */
export function versionSaver(savedBy: string | null, names: ReadonlyMap<string, string>): string {
  if (!savedBy) return "המערכת";
  return names.get(savedBy) ?? "משתמש/ת שכבר לא בעסק";
}

/** public.automation_version_restore's answer -> a Hebrew message. */
export function restoreMessage(data: unknown): { ok: boolean; message: string } {
  const answer = isObject(data) ? data : {};
  if (answer.ok === true) {
    return answer.unchanged === true
      ? { ok: true, message: "האוטומציה כבר זהה לגרסה הזו." }
      : { ok: true, message: "האוטומציה חזרה לגרסה שנבחרה. השמירה נוספה כגרסה חדשה." };
  }
  return { ok: false, message: "הגרסה כבר לא קיימת, או שאין הרשאה לשנות את האוטומציה." };
}
