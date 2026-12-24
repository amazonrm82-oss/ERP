// BIL-13 storage add-ons (backlog 20א, migration 021629): a monthly storage add-on the owner chooses on the plan screen. One
// size at a time; it raises the storage limit at once and joins the subscription's next renewal (monthly price x the cycle's
// months). Prices are set by the platform owner (app.storage_addon_prices, empty until then: the card is hidden). Removing it
// never deletes a file: over the new limit, new uploads are refused until space is freed.

export type StorageAddonSize = { gb: number; priceAgorot: number };
export type HeldStorageAddon = { gb: number; monthlyAgorot: number };

export type StorageAddons = {
  owner: boolean;
  sizes: StorageAddonSize[];
  addon: HeldStorageAddon | null;
  planGb: number | null;
  limitGb: number | null;
  usedBytes: number;
  renewsOn: string | null;
  renewalCycle: "monthly" | "annual" | null;
  renewalAddonNet: number;
  refused: string | null;
  busy: boolean;
};

const int = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const CODE = /^[a-z_]+:[a-z_]+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** public.billing_storage_addons' answer, checked; null when not allowed or malformed. */
export function parseStorageAddons(raw: unknown): StorageAddons | null {
  const r = obj(raw);
  if (!r || r.allowed !== true || !Array.isArray(r.sizes)) return null;
  const sizes = r.sizes.flatMap((s): StorageAddonSize[] => {
    const x = obj(s);
    const gb = x ? int(x.gb) : null;
    const price = x ? int(x.price_agorot) : null;
    return gb !== null && gb > 0 && price !== null && price > 0 ? [{ gb, priceAgorot: price }] : [];
  });
  const a = obj(r.addon);
  const addonGb = a ? int(a.gb) : null;
  const addonPrice = a ? int(a.monthly_agorot) : null;
  const addon = addonGb !== null && addonGb > 0 && addonPrice !== null && addonPrice > 0 ? { gb: addonGb, monthlyAgorot: addonPrice } : null;
  const cycle = r.renewal_cycle === "monthly" || r.renewal_cycle === "annual" ? r.renewal_cycle : null;
  return {
    owner: r.owner === true,
    sizes,
    addon,
    planGb: num(r.plan_gb),
    limitGb: num(r.limit_gb),
    usedBytes: Math.max(num(r.used_bytes) ?? 0, 0),
    renewsOn: typeof r.renews_on === "string" && DAY.test(r.renews_on) ? r.renews_on : null,
    renewalCycle: cycle,
    renewalAddonNet: Math.max(int(r.renewal_addon_net) ?? 0, 0),
    refused: typeof r.refused === "string" && CODE.test(r.refused) ? r.refused : null,
    busy: r.busy === true,
  };
}

/** Owner's decision: hidden until a size is priced; shown while the business holds an add-on (so it can be removed). */
export const showStorageAddons = (a: StorageAddons): boolean => a.sizes.length > 0 || a.addon !== null;

/** Whether usage is above the storage limit (no limit = never). */
export const overStorageLimit = (a: StorageAddons): boolean => a.limitGb !== null && a.usedBytes > a.limitGb * 1024 ** 3;

/** The limit the business would have after choosing a size (null = no limit). */
export const limitWith = (a: StorageAddons, gb: number | null): number | null => (a.planGb === null ? null : a.planGb + (gb ?? 0));

/** GB with up to one decimal, Hebrew digits grouping. */
export function gbText(gb: number): string {
  return `${new Intl.NumberFormat("he-IL", { maximumFractionDigits: 1 }).format(gb)} GB`;
}

export const bytesToGb = (bytes: number): number => bytes / 1024 ** 3;

export const STORAGE_ADDON_TEXT =
  "תוספת אחסון נכנסת לתוקף מיד ומצטרפת לחידוש המנוי הבא, לפי מחיר חודשי (במנוי שנתי, כפול 12). על שאר התקופה הנוכחית אין חיוב. אפשר להחליף גודל או להסיר בכל זמן. הסרה לא מוחקת קבצים: אם השימוש גבוה מהמכסה החדשה, אי אפשר יהיה להעלות קבצים חדשים עד שמפנים מקום.";

/** Why the owner cannot choose now, in plain Hebrew (DRAFT wording); null when choosing is open. */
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
  if (addons.owner && addons.busy && (addons.sizes.length > 0 || addons.addon !== null)) {
    return "חיוב אחר עדיין בטיפול. אפשר להוסיף, להחליף או להסיר את תוספת האחסון רק אחרי שהחיוב יסתיים או ייבדק. נסו שוב אחר כך.";
  }
  return addons.sizes.length > 0 ? storageAddonBlockedText(input) : null;
}

/** The line that says what the renewal adds (DRAFT wording); null without an add-on. */
export function renewalLine(a: StorageAddons, money: (agorot: number) => string, day: (iso: string) => string): string | null {
  // nothing is added to the renewal without an add-on, or while the plan has no storage cap (the database answers 0)
  if (!a.addon || a.renewalAddonNet <= 0) return null;
  const amount = money(a.renewalAddonNet);
  const cycle = a.renewalCycle === "annual" ? " (12 חודשים)" : "";
  return a.renewsOn
    ? `בחידוש הבא, ב-${day(a.renewsOn)}, יתווסף ${amount} לפני מע"מ${cycle} על תוספת האחסון.`
    : `תוספת האחסון מתווספת לחידוש המנוי: ${amount} לפני מע"מ${cycle}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The platform owner's prices
// ---------------------------------------------------------------------------------------------------------------------
export type PlatformStorageAddon = { gb: number; priceAgorot: number | null; holders: number };

/** public.platform_storage_addon_prices' answer, checked; null when malformed. */
export function parsePlatformStorageAddons(raw: unknown): PlatformStorageAddon[] | null {
  const r = obj(raw);
  if (!r || !Array.isArray(r.sizes)) return null;
  return r.sizes.flatMap((s): PlatformStorageAddon[] => {
    const x = obj(s);
    const gb = x ? int(x.gb) : null;
    if (!x || gb === null) return [];
    return [{ gb, priceAgorot: int(x.price_agorot), holders: Math.max(int(x.holders) ?? 0, 0) }];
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
