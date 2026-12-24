// BIL-13 storage add-ons (backlog 20א, owner (862) ג, (863) א, (864) א, (865) ב; migration 021629): one storage add-on size at a
// time, chosen by the owner on the plan screen. A first or larger size is charged at once for the days left of the paid period
// (annual: 12 x the monthly price, prorated) and takes effect only once paid; a smaller size or a removal waits for the end of
// the paid period, no refund. Renewals bill the size in force at the price holders pay (a rise reaches them 30 days after the
// change, with a notice). Prices are set by the platform owner (empty until then: the card is hidden). Removing never deletes
// a file: over the new limit, new uploads are refused until space is freed.

export type StorageAddonSize = { gb: number; priceAgorot: number };
export type HeldStorageAddon = { gb: number | null; nextGb: number | null; nextFrom: string | null; monthlyAgorot: number | null };
export type StorageAddonPriceChange = { gb: number; priceAgorot: number; effectiveOn: string };

export type StorageAddons = {
  owner: boolean;
  sizes: StorageAddonSize[];
  addon: HeldStorageAddon | null;
  planGb: number | null;
  limitGb: number | null;
  usedBytes: number;
  renewsOn: string | null;
  renewalCycle: "monthly" | "annual" | null;
  renewalGb: number | null;
  renewalAddonNet: number;
  priceChange: StorageAddonPriceChange | null;
  pendingGb: number | null;
  /** an add-on that ended because its period was not renewed (delta review 4) */
  lapsedGb: number | null;
  refused: string | null;
  busy: boolean;
};

export type StorageAddonOffer =
  | { gb: number; ok: true; action: "add" | "upgrade"; netAgorot: number; vatAgorot: number; vatRateBp: number; totalAgorot: number; daysLeft: number; cycle: "monthly" | "annual" }
  | { gb: number; ok: true; action: "schedule"; startsOn: string | null }
  | { gb: number; ok: false; refused: string };

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const CODE = /^[a-z_]+:[a-z_]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown): string | null => (typeof v === "string" && DAY.test(v) ? v : null);
const positive = (v: unknown): number | null => {
  const n = int(v);
  return n !== null && n > 0 ? n : null;
};

/** public.billing_storage_addons' answer, checked; null when not allowed or malformed. */
export function parseStorageAddons(raw: unknown): StorageAddons | null {
  const r = obj(raw);
  if (!r || r.allowed !== true || !Array.isArray(r.sizes)) return null;
  const sizes = r.sizes.flatMap((s): StorageAddonSize[] => {
    const x = obj(s);
    const gb = x ? positive(x.gb) : null;
    const price = x ? positive(x.price_agorot) : null;
    return gb !== null && price !== null ? [{ gb, priceAgorot: price }] : [];
  });
  const a = obj(r.addon);
  const nextGb = a ? int(a.next_gb) : null;
  const addon = a
    ? { gb: positive(a.gb), nextGb: nextGb !== null && nextGb >= 0 ? nextGb : null, nextFrom: day(a.next_from), monthlyAgorot: positive(a.monthly_agorot) }
    : null;
  const pc = obj(r.price_change);
  const pcGb = pc ? positive(pc.gb) : null;
  const pcPrice = pc ? positive(pc.price_agorot) : null;
  const pcDay = pc ? day(pc.effective_on) : null;
  const cycle = r.renewal_cycle === "monthly" || r.renewal_cycle === "annual" ? r.renewal_cycle : null;
  return {
    owner: r.owner === true,
    sizes,
    addon: addon && (addon.gb !== null || addon.nextGb !== null) ? addon : null,
    planGb: num(r.plan_gb),
    limitGb: num(r.limit_gb),
    usedBytes: Math.max(num(r.used_bytes) ?? 0, 0),
    renewsOn: day(r.renews_on),
    renewalCycle: cycle,
    renewalGb: positive(r.renewal_gb),
    renewalAddonNet: Math.max(int(r.renewal_addon_net) ?? 0, 0),
    priceChange: pcGb !== null && pcPrice !== null && pcDay !== null ? { gb: pcGb, priceAgorot: pcPrice, effectiveOn: pcDay } : null,
    pendingGb: positive(r.pending_gb),
    lapsedGb: positive(r.lapsed_gb),
    refused: typeof r.refused === "string" && CODE.test(r.refused) ? r.refused : null,
    busy: r.busy === true,
  };
}

/** public.billing_storage_addon_quote's answer for one size, checked; null when not allowed, malformed or nothing to do. */
export function parseStorageAddonQuote(gb: number, raw: unknown): StorageAddonOffer | null {
  const r = obj(raw);
  if (!r || r.allowed !== true) return null;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { gb, ok: false, refused: r.refused } : null;
  if (r.action === "schedule") return { gb, ok: true, action: "schedule", startsOn: day(r.starts_on) };
  if (r.action !== "add" && r.action !== "upgrade") return null;
  const net = int(r.net_agorot);
  const vat = int(r.vat_agorot);
  const rate = int(r.vat_rate_bp);
  const total = int(r.total_agorot);
  const left = int(r.days_left);
  const cycle = r.cycle === "annual" ? "annual" : r.cycle === "monthly" ? "monthly" : null;
  if (int(r.gb) !== gb || net === null || vat === null || rate === null || total === null || total !== net + vat || left === null || cycle === null) return null;
  return { gb, ok: true, action: r.action, netAgorot: net, vatAgorot: vat, vatRateBp: rate, totalAgorot: total, daysLeft: left, cycle };
}

/** Owner's decision: hidden until a size is priced; shown while the business holds an add-on (so it can be removed). */
export const showStorageAddons = (a: StorageAddons): boolean => a.sizes.length > 0 || a.addon !== null || a.pendingGb !== null || a.lapsedGb !== null;

/** Whether usage is above the storage limit (no limit = never). */
export const overStorageLimit = (a: StorageAddons): boolean => a.limitGb !== null && a.usedBytes > a.limitGb * 1024 ** 3;

/** The limit the business would have with a size (null = no limit). */
export const limitWith = (a: StorageAddons, gb: number | null): number | null => (a.planGb === null ? null : a.planGb + (gb ?? 0));

/** GB with up to one decimal. */
export function gbText(gb: number): string {
  return `${new Intl.NumberFormat("he-IL", { maximumFractionDigits: 1 }).format(gb)} GB`;
}

export const bytesToGb = (bytes: number): number => bytes / 1024 ** 3;

export const STORAGE_ADDON_TEXT =
  "תוספת או הגדלה מחויבות מיד על הימים שנותרו בתקופה ששולמה (במנוי שנתי, לפי 12 חודשים), ונכנסות לתוקף כשהחיוב עובר. אחר כך התוספת מצטרפת לכל חידוש של המנוי. הקטנה או הסרה נכנסות לתוקף בסוף התקופה ששולמה, בלי החזר. הסרה לא מוחקת קבצים: אם השימוש גבוה מהמכסה החדשה, אי אפשר יהיה להעלות קבצים חדשים עד שמפנים מקום.";

/** Why the owner cannot choose a larger size now, in plain Hebrew (DRAFT wording); null when choosing is open. */
export function storageAddonBlockedText(input: { providerReady: boolean; addons: StorageAddons }): string | null {
  const { addons } = input;
  if (!input.providerReady) return "הוספת אחסון מתוך המערכת עוד לא זמינה. כדי להוסיף אחסון, דברו איתנו:";
  if (!addons.owner) return "את תוספת האחסון בוחרים הבעלים של העסק.";
  if (addons.busy) return "חיוב אחר עדיין בטיפול. אפשר לשנות את תוספת האחסון אחרי שיסתיים.";
  switch (addons.refused) {
    case null:
      return null;
    case "billing:cancel_scheduled":
      return "ביטול המנוי מתוכנן, ולכן אי אפשר להוסיף עכשיו אחסון.";
    case "billing:storage_unpaid":
      return "אפשר להוסיף אחסון רק כשתקופת מנוי ששולמה רצה.";
    case "billing:storage_unlimited":
      return "בחבילה הנוכחית אין מגבלת אחסון, ולכן אין צורך בתוספת.";
    default:
      return "אי אפשר לשנות את תוספת האחסון כרגע.";
  }
}

/**
 * The one line under the sizes (DRAFT wording); null when there is nothing to say. While a charge is open (pending, or
 * unrecorded until staff check it) the owner sees one line that covers adding, changing and removing.
 */
export function storageAddonNotice(input: { providerReady: boolean; addons: StorageAddons }): string | null {
  const { addons } = input;
  if (addons.owner && addons.pendingGb !== null) {
    return `החיוב על תוספת של ${gbText(addons.pendingGb)} בטיפול. התוספת תיכנס לתוקף כשהחיוב יעבור, ועד אז אי אפשר לשנות או להסיר אותה.`;
  }
  if (addons.owner && addons.busy && (addons.sizes.length > 0 || addons.addon !== null)) {
    return "חיוב אחר עדיין בטיפול. אפשר להוסיף, להחליף או להסיר את תוספת האחסון רק אחרי שהחיוב יסתיים או ייבדק. נסו שוב אחר כך.";
  }
  return addons.sizes.length > 0 ? storageAddonBlockedText(input) : null;
}

/** The scheduled change, in plain Hebrew (DRAFT wording); null without one. */
export function scheduledLine(a: StorageAddons, dayText: (iso: string) => string): string | null {
  if (!a.addon || a.addon.nextGb === null || !a.addon.nextFrom) return null;
  return a.addon.nextGb === 0
    ? `התוספת תוסר ב-${dayText(a.addon.nextFrom)}, בסוף התקופה ששולמה.`
    : `התוספת תוקטן ל-${gbText(a.addon.nextGb)} ב-${dayText(a.addon.nextFrom)}, בסוף התקופה ששולמה.`;
}

/** The line that says what the renewal adds (DRAFT wording); null when it adds nothing. */
export function renewalLine(a: StorageAddons, money: (agorot: number) => string, dayText: (iso: string) => string): string | null {
  // nothing is added without an add-on in the renewed period, or while the plan has no storage cap (the database answers 0)
  if (a.renewalGb === null || a.renewalAddonNet <= 0) return null;
  const amount = money(a.renewalAddonNet);
  const cycle = a.renewalCycle === "annual" ? " (12 חודשים)" : "";
  return a.renewsOn
    ? `בחידוש הבא, ב-${dayText(a.renewsOn)}, יתווסף ${amount} לפני מע"מ${cycle} על תוספת של ${gbText(a.renewalGb)}.`
    : `תוספת האחסון מתווספת לחידוש המנוי: ${amount} לפני מע"מ${cycle}.`;
}

/** Delta review 4: an add-on that ended unpaid (DRAFT wording); null without one. */
export function lapsedLine(a: StorageAddons): string | null {
  if (a.lapsedGb === null) return null;
  return `תוספת האחסון של ${gbText(a.lapsedGb)} הסתיימה כי המנוי לא חודש. היא לא תחזור עם רכישת חבילה, ואפשר לבחור אותה שוב אחרי הרכישה.`;
}

/** Delta review 4: the purchase quote's line about an add-on that does not carry over (DRAFT wording). */
export function droppedOnPurchaseLine(gb: number | null | undefined): string | null {
  if (typeof gb !== "number" || !Number.isInteger(gb) || gb <= 0) return null;
  return `תוספת האחסון של ${gbText(gb)} לא עוברת לחבילה החדשה. אפשר לבחור אותה שוב אחרי הרכישה.`;
}

/** (865) ב: a price change waiting to reach the add-on (DRAFT wording); null without one. */
export function priceChangeLine(a: StorageAddons, money: (agorot: number) => string, dayText: (iso: string) => string): string | null {
  if (!a.priceChange) return null;
  return `המחיר של תוספת ${gbText(a.priceChange.gb)} יהיה ${money(a.priceChange.priceAgorot)} לחודש לפני מע"מ בכל חידוש מ-${dayText(a.priceChange.effectiveOn)}. אפשר להקטין או להסיר את התוספת לפני כן.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The platform owner's prices
// ---------------------------------------------------------------------------------------------------------------------
export type PlatformStorageAddon = {
  gb: number;
  priceAgorot: number | null;
  onSale: boolean;
  holderPriceAgorot: number | null;
  pending: { priceAgorot: number; effectiveFrom: string } | null;
  holders: number;
};

/** public.platform_storage_addon_prices' answer, checked; null when malformed. */
export function parsePlatformStorageAddons(raw: unknown): PlatformStorageAddon[] | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.sizes)) return null;
  return r.sizes.flatMap((s): PlatformStorageAddon[] => {
    const x = obj(s);
    const gb = x ? int(x.gb) : null;
    if (!x || gb === null) return [];
    const p = obj(x.pending);
    const pPrice = p ? int(p.price_agorot) : null;
    return [{
      gb,
      priceAgorot: int(x.price_agorot),
      onSale: x.on_sale === true,
      holderPriceAgorot: int(x.holder_price_agorot),
      pending: p && pPrice !== null && typeof p.effective_from === "string" ? { priceAgorot: pPrice, effectiveFrom: p.effective_from } : null,
      holders: Math.max(int(x.holders) ?? 0, 0),
    }];
  });
}

/** A typed size in whole GB, 1..10,000; null when not valid. */
export function parseStorageAddonGb(text: string): number | null {
  const t = text.replace(/[,\s]|GB/gi, "");
  if (!/^\d{1,5}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 10_000 ? n : null;
}

/** A typed monthly price in whole shekels, 1..100,000 -> agorot; empty = null (off sale); undefined when not valid. */
export function parseStorageAddonPrice(text: string): number | null | undefined {
  const t = text.replace(/[₪,\s]/g, "");
  if (t === "") return null;
  if (!/^\d{1,6}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 100_000 ? n * 100 : undefined;
}
