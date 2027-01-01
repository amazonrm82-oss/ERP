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

// FSM-02: a service call's statuses (the check of public.service_calls.status, migration service_calls).
export const SERVICE_CALL_STATUSES = ["open", "scheduled", "on_the_way", "in_progress", "done", "cancelled"] as const;
export type ServiceCallStatus = (typeof SERVICE_CALL_STATUSES)[number];

export const SERVICE_CALL_STATUS_LABELS: Record<ServiceCallStatus, string> = {
  open: "פתוחה",
  scheduled: "נקבע מועד",
  on_the_way: "הטכנאי בדרך",
  in_progress: "בטיפול",
  done: "הושלמה",
  cancelled: "בוטלה",
};

export const OPEN_SERVICE_CALL_STATUSES: readonly ServiceCallStatus[] = ["open", "scheduled", "on_the_way", "in_progress"];

export function isServiceCallStatus(value: unknown): value is ServiceCallStatus {
  return typeof value === "string" && (SERVICE_CALL_STATUSES as readonly string[]).includes(value);
}

export const SERVICE_CALL_SOURCE_LABELS = { manual: "ידנית", ticket: "מפנייה", deal: "מעסקה" } as const;

export const SERVICE_CALL_DESCRIPTION_MAX = 5000;
export const SERVICE_CALL_TYPE_NAME_MAX = 60;
