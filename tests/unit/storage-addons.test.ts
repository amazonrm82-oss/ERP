import { describe, expect, it } from "vitest";

import {
  droppedOnPurchaseLine,
  lapsedLine,
  limitWith,
  overStorageLimit,
  parsePlatformStorageAddons,
  parseStorageAddonGb,
  parseStorageAddonPrice,
  parseStorageAddonQuote,
  parseStorageAddons,
  priceChangeLine,
  renewalLine,
  scheduledLine,
  showStorageAddons,
  storageAddonBlockedText,
  storageAddonNotice,
  type StorageAddons,
} from "@/features/storage-addons/addons";
import { REQUEST_PURPOSES } from "@/features/platform/billing-screen";
import { PURPOSE_LABELS } from "@/features/subscription-billing/summary";

const answer = {
  allowed: true,
  owner: true,
  sizes: [{ gb: 10, price_agorot: 1900 }, { gb: 50, price_agorot: 5900 }, { gb: "x", price_agorot: 1 }],
  addon: { gb: 10, next_gb: null, next_from: null, monthly_agorot: 1900 },
  plan_gb: 2,
  limit_gb: 12,
  used_bytes: 3 * 1024 ** 3,
  renews_on: "2027-01-10",
  renewal_cycle: "monthly",
  renewal_gb: 10,
  renewal_addon_net: 1900,
  price_change: null,
  pending_gb: null,
  refused: null,
  busy: false,
};
const money = (n: number) => `₪${n / 100}`;
const day = (d: string) => d;

describe("BIL-13 storage add-ons", () => {
  it("delta review 4: an add-on that ended unpaid is named, and a purchase says it does not carry over", () => {
    const lapsed = parseStorageAddons({ ...answer, lapsed_gb: 10 });
    expect(lapsed?.lapsedGb).toBe(10);
    expect(lapsed ? lapsedLine(lapsed) : null).toContain("הסתיימה");
    expect(parseStorageAddons(answer)?.lapsedGb).toBeNull();
    expect(droppedOnPurchaseLine(10)).toContain("לא עוברת");
    expect(droppedOnPurchaseLine(null)).toBeNull();
    expect(droppedOnPurchaseLine(0)).toBeNull();
  });

  it("the purpose is labelled and filterable", () => {
    expect(PURPOSE_LABELS.storage_addon).toBeTruthy();
    expect((REQUEST_PURPOSES as readonly string[]).includes("storage_addon")).toBe(true);
  });

  it("parses the plan screen's answer and drops malformed sizes", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(a.sizes).toEqual([{ gb: 10, priceAgorot: 1900 }, { gb: 50, priceAgorot: 5900 }]);
    expect(a.addon).toEqual({ gb: 10, nextGb: null, nextFrom: null, monthlyAgorot: 1900 });
    expect(a).toMatchObject({ planGb: 2, limitGb: 12, renewsOn: "2027-01-10", renewalGb: 10, renewalAddonNet: 1900, refused: null });
    expect(parseStorageAddons({ allowed: false })).toBeNull();
    expect(parseStorageAddons({ ...answer, refused: "DROP TABLE" })?.refused).toBeNull();
    const removal = parseStorageAddons({ ...answer, addon: { gb: 10, next_gb: 0, next_from: "2027-01-10" } }) as StorageAddons;
    expect(removal.addon).toMatchObject({ nextGb: 0, nextFrom: "2027-01-10" });
  });

  it("parses a quote: a charge, a scheduled smaller size, a refusal", () => {
    expect(parseStorageAddonQuote(10, { allowed: true, action: "add", gb: 10, net_agorot: 1267, vat_agorot: 228, vat_rate_bp: 1800, total_agorot: 1495, days_left: 20, cycle: "monthly" }))
      .toEqual({ gb: 10, ok: true, action: "add", netAgorot: 1267, vatAgorot: 228, vatRateBp: 1800, totalAgorot: 1495, daysLeft: 20, cycle: "monthly" });
    expect(parseStorageAddonQuote(10, { allowed: true, action: "add", gb: 10, net_agorot: 1, vat_agorot: 1, vat_rate_bp: 1800, total_agorot: 3, days_left: 1, cycle: "monthly" })).toBeNull();
    expect(parseStorageAddonQuote(10, { allowed: true, action: "schedule", starts_on: "2027-01-10" })).toEqual({ gb: 10, ok: true, action: "schedule", startsOn: "2027-01-10" });
    expect(parseStorageAddonQuote(10, { allowed: true, refused: "billing:storage_unpaid" })).toEqual({ gb: 10, ok: false, refused: "billing:storage_unpaid" });
    expect(parseStorageAddonQuote(10, { allowed: true, action: "unchanged" })).toBeNull();
    expect(parseStorageAddonQuote(10, { allowed: false })).toBeNull();
  });

  it("is hidden until a size is priced, unless an add-on is held or being paid", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(showStorageAddons(a)).toBe(true);
    expect(showStorageAddons({ ...a, sizes: [] })).toBe(true);
    expect(showStorageAddons({ ...a, sizes: [], addon: null })).toBe(false);
    expect(showStorageAddons({ ...a, sizes: [], addon: null, pendingGb: 10 })).toBe(true);
  });

  it("works out the limit and whether usage is over it", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(limitWith(a, 50)).toBe(52);
    expect(limitWith({ ...a, planGb: null }, 50)).toBeNull();
    expect(overStorageLimit(a)).toBe(false);
    expect(overStorageLimit({ ...a, limitGb: 2 })).toBe(true);
    expect(overStorageLimit({ ...a, limitGb: null })).toBe(false);
  });

  it("says why the owner cannot choose a larger size", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(storageAddonBlockedText({ providerReady: true, addons: a })).toBeNull();
    expect(storageAddonBlockedText({ providerReady: false, addons: a })).toContain("עוד לא זמינה");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, owner: false } })).toContain("הבעלים");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, refused: "billing:cancel_scheduled" } })).toContain("ביטול המנוי");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, refused: "billing:storage_unpaid" } })).toContain("ששולמה");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, refused: "billing:storage_unlimited" } })).toContain("אין מגבלת");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, refused: "billing:closed" } })).toContain("כרגע");
  });

  it("shows one line under the sizes, one line only while a charge is open", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(storageAddonNotice({ providerReady: true, addons: a })).toBeNull();
    const busy = storageAddonNotice({ providerReady: true, addons: { ...a, busy: true } }) as string;
    expect(busy).toContain("להסיר");
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, busy: true, sizes: [] } })).toBe(busy);
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, busy: true, pendingGb: 50 } })).toContain("כשהחיוב יעבור");
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, busy: true, owner: false } })).toContain("הבעלים");
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, sizes: [], refused: "billing:closed" } })).toBeNull();
  });

  it("writes the scheduled, renewal and price-change lines", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(scheduledLine(a, day)).toBeNull();
    expect(scheduledLine({ ...a, addon: { gb: 50, nextGb: 0, nextFrom: "2027-01-10", monthlyAgorot: 5900 } }, day)).toContain("תוסר");
    expect(scheduledLine({ ...a, addon: { gb: 50, nextGb: 10, nextFrom: "2027-01-10", monthlyAgorot: 5900 } }, day)).toContain("תוקטן");
    expect(renewalLine(a, money, day)).toContain("₪19");
    expect(renewalLine({ ...a, renewalCycle: "annual", renewalAddonNet: 22800 }, money, day)).toContain("12 חודשים");
    expect(renewalLine({ ...a, renewalGb: null }, money, day)).toBeNull();
    // a plan with no storage cap: the database answers 0 and the line is hidden
    expect(renewalLine({ ...a, renewalAddonNet: 0 }, money, day)).toBeNull();
    expect(priceChangeLine(a, money, day)).toBeNull();
    expect(priceChangeLine({ ...a, priceChange: { gb: 10, priceAgorot: 2500, effectiveOn: "2027-02-01" } }, money, day)).toContain("₪25");
  });

  it("reads the platform owner's typed size and price, and the staff list", () => {
    expect(parseStorageAddonGb("10")).toBe(10);
    expect(parseStorageAddonGb("200 GB")).toBe(200);
    expect(parseStorageAddonGb("0")).toBeNull();
    expect(parseStorageAddonGb("10001")).toBeNull();
    expect(parseStorageAddonPrice("19")).toBe(1900);
    expect(parseStorageAddonPrice("₪ 149")).toBe(14900);
    expect(parseStorageAddonPrice("")).toBeNull();
    expect(parseStorageAddonPrice("0")).toBeUndefined();
    expect(parsePlatformStorageAddons({ sizes: [{ gb: 10, price_agorot: 1900, on_sale: false, holder_price_agorot: 1500, pending: { price_agorot: 2500, effective_from: "2027-02-01T00:00:00Z" }, holders: 2 }, { gb: "x" }] }))
      .toEqual([{ gb: 10, priceAgorot: 1900, onSale: false, holderPriceAgorot: 1500, pending: { priceAgorot: 2500, effectiveFrom: "2027-02-01T00:00:00Z" }, holders: 2 }]);
    expect(parsePlatformStorageAddons(null)).toBeNull();
  });
});
