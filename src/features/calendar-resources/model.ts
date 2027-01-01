import { z } from "zod";

// CAL-17: rooms and equipment a meeting books. Mirrors public.calendar_resources (migration calendar_resources).

export const RESOURCE_KINDS = ["room", "equipment"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const RESOURCE_KIND_LABELS: Record<ResourceKind, string> = { room: "חדר", equipment: "ציוד" };

/** At most 50 per business (hint calendar_resources:max). */
export const RESOURCES_MAX = 50;
export const RESOURCE_NAME_MAX = 80;

export type CalendarResource = { id: string; name: string; kind: ResourceKind; isActive: boolean };

export function resourceKind(value: unknown): ResourceKind {
  return value === "equipment" ? "equipment" : "room";
}

/** The name as the database keeps it (trimmed, 1..80), or a Hebrew message. */
export function cleanResourceName(value: FormDataEntryValue | null): { ok: true; value: string } | { ok: false; message: string } {
  const name = typeof value === "string" ? value.trim() : "";
  if (name === "") return { ok: false, message: "יש לכתוב שם." };
  if ([...name].length > RESOURCE_NAME_MAX) return { ok: false, message: `עד ${RESOURCE_NAME_MAX} תווים.` };
  return { ok: true, value: name };
}

/** One resource in the meeting form's picker: free or taken for the asked time, and whether this meeting holds it. */
export type PickerResource = CalendarResource & { taken: boolean; held: boolean };
export type PickerAnswer = { enabled: boolean; resources: PickerResource[] };

const pickerSchema = z.object({
  enabled: z.boolean(),
  resources: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      kind: z.string(),
      is_active: z.boolean(),
      taken: z.boolean(),
      held: z.boolean(),
    }),
  ),
});

/** public.calendar_resources_for_meeting's answer, checked; null when it is not that shape. */
export function parsePickerAnswer(value: unknown): PickerAnswer | null {
  const parsed = pickerSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    enabled: parsed.data.enabled,
    resources: parsed.data.resources.map((r) => ({ id: r.id, name: r.name, kind: resourceKind(r.kind), isActive: r.is_active, taken: r.taken, held: r.held })),
  };
}

/** The picker shows when the plan holds the key and there is something to pick, or the meeting already holds something. */
export function pickerShown(answer: PickerAnswer | null): boolean {
  if (!answer) return false;
  return answer.resources.some((r) => r.held) || (answer.enabled && answer.resources.length > 0);
}

/** "חדר טיפולים 1, מקרן" — the names a meeting holds, for the calendar. */
export function resourceNamesText(names: string[]): string {
  return names.join(", ");
}

/** The resource ids a form sent, when it showed the picker (marker `resources_shown`); null = leave them as they are. */
export const resourceIdsSchema = z.array(z.string().uuid()).max(RESOURCES_MAX);
export function resourceIdsFromForm(formData: FormData): { ok: true; ids: string[] | null } | { ok: false } {
  if (formData.get("resources_shown") !== "1") return { ok: true, ids: null };
  const parsed = resourceIdsSchema.safeParse([...new Set(formData.getAll("resource_ids").map(String))]);
  return parsed.success ? { ok: true, ids: parsed.data } : { ok: false };
}
