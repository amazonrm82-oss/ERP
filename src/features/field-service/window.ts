import { formatDate, zoneDate, zoneTime } from "@/lib/format";

/** FSM-02: an arrival window as the business reads it: "12.3.2027, 10:00–12:00" (no end: "משעה 10:00"). */
export function windowText(start: string | null, end: string | null, timeZone: string): string {
  if (!start) return "";
  const from = new Date(start);
  const day = formatDate(`${zoneDate(from, timeZone)}T12:00:00Z`);
  if (!end) return `${day}, משעה ${zoneTime(from, timeZone)}`;
  return `${day}, ${zoneTime(from, timeZone)}–${zoneTime(new Date(end), timeZone)}`;
}

/** The form's three fields of a stored window, in the business's zone. */
export function windowFields(start: string | null, end: string | null, timeZone: string): { window_date: string; window_from: string; window_until: string } {
  if (!start) return { window_date: "", window_from: "", window_until: "" };
  return {
    window_date: zoneDate(new Date(start), timeZone),
    window_from: zoneTime(new Date(start), timeZone),
    window_until: end ? zoneTime(new Date(end), timeZone) : "",
  };
}
