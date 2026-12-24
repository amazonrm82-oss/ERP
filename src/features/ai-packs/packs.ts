// BIL-13 (owner (822) א): AI credit packs, bought by the owner on the plan screen through Mexuz's billing layer (the fake
// clearing provider until Grow). Prices are set by the platform owner (app.ai_pack_prices, empty until then: the packs are
// hidden). Bought credits accumulate and never expire while the business lives; an AI action first uses the plan's included
// credits of its month, and only then draws its weight from the bought balance (every action weighs 1 credit but the document scan, 2; owner (866) ב).

export const AI_PACK_SIZE_RANGE = { min: 10, max: 1_000_000 } as const;

export type AiPackOnSale = { credits: number; priceAgorot: number };
export type AiPackMovement = { kind: "grant" | "purchase" | "clear"; amount: number; balanceAfter: number; at: string };

export type AiPacks = {
  packs: AiPackOnSale[];
  balance: number;
  planQuota: number | null;
  used: number;
  movements: AiPackMovement[];
};

export type AiPackOffer =
  | { credits: number; ok: true; netAgorot: number; vatAgorot: number; vatRateBp: number; totalAgorot: number }
  | { credits: number; ok: false; refused: string };

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const CODE = /^[a-z_]+:[a-z_]+$/;
const MOVEMENT_KINDS = ["grant", "purchase", "clear"] as const;

/** public.billing_ai_packs' answer, checked; null when not allowed or malformed. */
export function parseAiPacks(raw: unknown): AiPacks | null {
  const r = obj(raw);
  if (!r || r.allowed !== true || !Array.isArray(r.packs)) return null;
  const packs = r.packs.flatMap((p): AiPackOnSale[] => {
    const x = obj(p);
    const credits = x ? int(x.credits) : null;
    const price = x ? int(x.price_agorot) : null;
    return credits !== null && credits > 0 && price !== null && price > 0 ? [{ credits, priceAgorot: price }] : [];
  });
  const movements = Array.isArray(r.movements)
    ? r.movements.flatMap((m): AiPackMovement[] => {
        const x = obj(m);
        if (!x || typeof x.kind !== "string" || !(MOVEMENT_KINDS as readonly string[]).includes(x.kind)) return [];
        const amount = int(x.amount);
        const after = int(x.balance_after);
        if (amount === null || after === null || typeof x.at !== "string") return [];
        return [{ kind: x.kind as AiPackMovement["kind"], amount, balanceAfter: after, at: x.at }];
      })
    : [];
  return { packs, balance: int(r.balance) ?? 0, planQuota: num(r.plan_quota), used: int(r.used) ?? 0, movements };
}

/** public.billing_ai_pack_quote's answer, checked; null when not allowed or malformed. */
export function parseAiPackQuote(credits: number, raw: unknown): AiPackOffer | null {
  const r = obj(raw);
  if (!r || r.allowed !== true) return null;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { credits, ok: false, refused: r.refused } : null;
  const net = int(r.net_agorot);
  const vat = int(r.vat_agorot);
  const rate = int(r.vat_rate_bp);
  const total = int(r.total_agorot);
  if (int(r.credits) !== credits || net === null || vat === null || rate === null || total === null || total !== net + vat) return null;
  return { credits, ok: true, netAgorot: net, vatAgorot: vat, vatRateBp: rate, totalAgorot: total };
}

/** The card shows while a pack is on sale ((822) א: hidden until priced), or while the business holds bought credits. */
export const showAiPacks = (p: AiPacks): boolean => p.packs.length > 0 || p.balance > 0;

export const AI_PACK_TEXT =
  "קרדיטים שנרכשו נצברים ולא פגים כל עוד העסק פעיל. כל פעולת AI משתמשת קודם בקרדיטים הכלולים בחבילה החודש, ורק כשהם נגמרים היא משתמשת בקרדיטים שנרכשו (היום כל פעולה, מכל סוג, עולה קרדיט אחד).";

export const AI_PACK_MOVEMENT_LABELS: Record<AiPackMovement["kind"], string> = {
  grant: "הוספה על ידי מקסוז",
  purchase: "רכישה",
  clear: "איפוס",
};

/** Why the owner cannot buy now, in plain Hebrew (DRAFT wording); null when buying is open. */
export function aiPackBlockedText(input: { providerReady: boolean; owner: boolean; hasMethod: boolean; offers: AiPackOffer[] }): string | null {
  if (!input.providerReady) return "רכישה מתוך המערכת עוד לא זמינה. כדי לרכוש קרדיטים, דברו איתנו:";
  if (!input.owner) return "את חבילות קרדיטי ה-AI רוכשים הבעלים של העסק.";
  const refused = input.offers.find((o) => !o.ok);
  if (refused && !refused.ok) {
    if (refused.refused === "billing:cancel_scheduled") return "ביטול המנוי מתוכנן, ולכן אי אפשר לרכוש עכשיו קרדיטי AI.";
    if (refused.refused === "billing:ai_pack_closed") return "אפשר לרכוש קרדיטי AI רק כשהעסק פעיל. כדי לפתוח את העסק, שלמו קודם על המנוי.";
    if (refused.refused === "billing:ai_unlimited") return "בחבילה הנוכחית אין מגבלה על קרדיטי AI, ולכן אין צורך לרכוש עוד.";
    if (refused.refused === "ai:not_yet") return "יכולות ה-AI עוד לא נפתחו, ולכן אי אפשר לרכוש עכשיו קרדיטים.";
    return "אי אפשר לרכוש קרדיטי AI כרגע.";
  }
  if (input.offers.length === 0) return "אי אפשר לרכוש קרדיטי AI כרגע. נסו שוב מאוחר יותר.";
  if (!input.hasMethod) return "כדי לרכוש קרדיטים, שמרו קודם אמצעי תשלום בחלק \"תשלום\" במסך הזה.";
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The platform owner's prices
// ---------------------------------------------------------------------------------------------------------------------
export type PlatformAiPack = { credits: number; priceAgorot: number | null; updatedAt: string | null };

/** public.platform_ai_pack_prices' answer, checked; null when malformed. */
export function parsePlatformAiPacks(raw: unknown): PlatformAiPack[] | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.packs)) return null;
  return r.packs.flatMap((p): PlatformAiPack[] => {
    const x = obj(p);
    const credits = x ? int(x.credits) : null;
    if (!x || credits === null) return [];
    return [{ credits, priceAgorot: int(x.price_agorot), updatedAt: typeof x.updated_at === "string" ? x.updated_at : null }];
  });
}

/** A typed number of credits, 10..1,000,000; null when not valid. */
export function parseAiPackCredits(text: string): number | null {
  const t = text.replace(/[,\s]/g, "");
  if (!/^\d{1,7}$/.test(t)) return null;
  const n = Number(t);
  return n >= AI_PACK_SIZE_RANGE.min && n <= AI_PACK_SIZE_RANGE.max ? n : null;
}

/** A typed price in whole shekels, 1..100,000 -> agorot; empty = null (off sale); undefined when not valid. */
export function parseAiPackPrice(text: string): number | null | undefined {
  const t = text.replace(/[₪,\s]/g, "");
  if (t === "") return null;
  if (!/^\d{1,6}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 100_000 ? n * 100 : undefined;
}
