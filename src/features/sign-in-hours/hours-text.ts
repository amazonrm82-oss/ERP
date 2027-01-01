// USR-15: the sign-in hours as short Hebrew lines, one per day that has hours ("ראשון: 08:00–12:00, 16:00–19:00").
import { WEEKDAYS, type WorkingHours } from "@/features/profile/working-hours";

export function signInHoursLines(hours: WorkingHours): string[] {
  return WEEKDAYS.flatMap(({ key, label }) => {
    const ranges = hours[key];
    if (!ranges || ranges.length === 0) return [];
    return [`${label}: ${ranges.map((r) => `${r.start}–${r.end}`).join(", ")}`];
  });
}
