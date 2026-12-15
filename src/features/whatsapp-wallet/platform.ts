// WA-06 (owner (751) א): what the platform owner sets for the WhatsApp wallet: Meta's cost and the customer's price per
// category (agorot, up to 4 places), and up to 5 load amounts (whole agorot).

import { WHATSAPP_CATEGORIES, type WhatsAppCategory } from "./wallet";

export type PlatformWhatsAppPrice = { category: WhatsAppCategory; metaCostAgorot: number | null; priceAgorot: number | null; updatedAt: string | null };
export type PlatformWhatsAppPrices = { prices: PlatformWhatsAppPrice[]; packs: number[] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const isWhatsAppCategory = (v: unknown): v is WhatsAppCategory => typeof v === "string" && (WHATSAPP_CATEGORIES as readonly string[]).includes(v);

/** public.platform_whatsapp_prices' answer, checked; null when malformed. */
export function parsePlatformWhatsAppPrices(raw: unknown): PlatformWhatsAppPrices | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.prices)) return null;
  const prices = r.prices.flatMap((p): PlatformWhatsAppPrice[] => {
    if (!p || typeof p !== "object") return [];
    const x = p as Record<string, unknown>;
    if (!isWhatsAppCategory(x.category)) return [];
    return [{ category: x.category, metaCostAgorot: num(x.meta_cost_agorot), priceAgorot: num(x.price_agorot), updatedAt: typeof x.updated_at === "string" ? x.updated_at : null }];
  });
  const packs = Array.isArray(r.packs) ? r.packs.flatMap((p) => (typeof p === "number" && Number.isInteger(p) ? [p] : [])) : [];
  return { prices, packs };
}

/** "50, 200" shekels -> [5000, 20000] agorot (whole shekels, 1..100,000, up to 5); null when not valid. Empty = none. */
export function parsePackAmounts(text: string): number[] | null {
  const parts = text
    .split(/[,\s]+/)
    .map((p) => p.replace(/₪/g, "").trim())
    .filter((p) => p !== "");
  if (parts.length > 5) return null;
  const amounts: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,6}$/.test(p)) return null;
    const shekels = Number(p);
    if (shekels < 1 || shekels > 100_000) return null;
    amounts.push(shekels * 100);
  }
  return [...new Set(amounts)].sort((a, b) => a - b);
}

/** A margin line for staff: the customer price against Meta's cost (null when either is missing). */
export function marginText(p: Pick<PlatformWhatsAppPrice, "metaCostAgorot" | "priceAgorot">): string | null {
  if (p.metaCostAgorot === null || p.priceAgorot === null) return null;
  const diff = Number((p.priceAgorot - p.metaCostAgorot).toFixed(4));
  if (p.metaCostAgorot === 0) return `מרווח ${diff} אגורות`;
  const pct = Math.round((diff / p.metaCostAgorot) * 100);
  return `מרווח ${diff} אגורות (${pct}%)`;
}
