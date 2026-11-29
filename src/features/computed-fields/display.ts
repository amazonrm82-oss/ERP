import { formatMoney, formatNumber } from "@/lib/format";

import type { ComputedConfig } from "./config";

/**
 * FLD-12: a computed value as text. A formula's value comes from public.computed_field_values already rounded to its
 * decimals (a currency formula in agorot); a roll-up is a count or agorot; a running number is shown after its prefix.
 */
export function formatComputed(config: ComputedConfig | null | undefined, value: unknown): string | null {
  if (!config || typeof value !== "number" || !Number.isFinite(value)) return null;
  if (config.kind === "formula") {
    if (config.format === "currency") return formatMoney(Math.round(value));
    if (config.format === "percent") return `${formatNumber(value)}%`;
    return formatNumber(value);
  }
  if (config.kind === "rollup") {
    return config.format === "money" ? formatMoney(value) : formatNumber(value);
  }
  return `${config.prefix}${Math.trunc(value)}`;
}
