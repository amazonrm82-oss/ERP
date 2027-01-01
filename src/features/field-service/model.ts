// FSM-01: the limits of an asset's fields, mirroring the checks of public.assets (migration field_service).
export const ASSET_NAME_MAX = 200;
export const ASSET_SERIAL_MAX = 100;
export const ASSET_ADDRESS_MAX = 500;
export const ASSET_NOTES_MAX = 2000;

export type WarrantyState = "none" | "active" | "ending" | "ended";

/** The warranty's state on a given day (YYYY-MM-DD): ending = within 30 days. */
export function warrantyState(endsOn: string | null, today: string): WarrantyState {
  if (!endsOn) return "none";
  if (endsOn < today) return "ended";
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 30);
  return endsOn <= soon.toISOString().slice(0, 10) ? "ending" : "active";
}

export const WARRANTY_LABELS: Record<WarrantyState, string> = {
  none: "",
  active: "באחריות",
  ending: "האחריות מסתיימת בקרוב",
  ended: "האחריות הסתיימה",
};

