// BIL-06: before a downgrade, what the new plan's quotas leave out and which capabilities it switches off. Read only: the
// usage from public.org_plan_usage (the settings page's rows) and the target plan's own limits and features. Nothing is
// deleted when the plan changes; a record over a quota stays, and new ones are refused until the business is back under it.

import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";

export type UsageLine = { key: string; label: string; used: number; limit: number | null; unit?: string };
export type Exceeding = { key: string; label: string; used: number; limit: number; unit?: string };

const asNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const isOn = (features: unknown, key: string) =>
  !!features && typeof features === "object" && !Array.isArray(features) && (features as Record<string, unknown>)[key] === true;

/** The usage rows the target plan's limit is below (a missing limit in the target plan = no limit). */
export function exceedingQuotas(usage: readonly UsageLine[], targetLimits: unknown): Exceeding[] {
  const limits = targetLimits && typeof targetLimits === "object" && !Array.isArray(targetLimits) ? (targetLimits as Record<string, unknown>) : {};
  const out: Exceeding[] = [];
  for (const row of usage) {
    const limit = asNumber(limits[row.key]);
    if (limit !== null && row.used > limit) out.push({ key: row.key, label: row.label, used: row.used, limit, unit: row.unit });
  }
  return out;
}

/** The built capabilities that are on now and off in the target plan (core capabilities are never switched off). */
export function switchedOff(currentFeatures: unknown, targetFeatures: unknown): string[] {
  return PLAN_CAPABILITIES.filter((c) => c.built && !c.core && isOn(currentFeatures, c.feature) && !isOn(targetFeatures, c.feature)).map((c) => c.label);
}
