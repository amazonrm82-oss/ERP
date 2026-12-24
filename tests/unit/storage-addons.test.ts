import { describe, expect, it } from "vitest";

import {
  limitWith,
  overStorageLimit,
  parsePlatformStorageAddons,
  parseStorageAddonGb,
  parseStorageAddonPrice,
  parseStorageAddons,
  renewalLine,
  showStorageAddons,
  storageAddonBlockedText,
  storageAddonNotice,
  type StorageAddons,
} from "@/features/storage-addons/addons";

const answer = {
  allowed: true,
  owner: true,
  sizes: [{ gb: 10, price_agorot: 1900 }, { gb: 50, price_agorot: 5900 }, { gb: "x", price_agorot: 1 }],
  addon: { gb: 10, monthly_agorot: 1900, set_at: "2026-12-24T10:00:00Z" },
  plan_gb: 2,
  limit_gb: 12,
  used_bytes: 3 * 1024 ** 3,
  renews_on: "2027-01-10",
  renewal_cycle: "monthly",
  renewal_addon_net: 1900,
  refused: null,
  busy: false,
};

describe("BIL-13 storage add-ons", () => {
  it("parses the plan screen's answer and drops malformed sizes", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(a.sizes).toEqual([{ gb: 10, priceAgorot: 1900 }, { gb: 50, priceAgorot: 5900 }]);
    expect(a.addon).toEqual({ gb: 10, monthlyAgorot: 1900 });
    expect(a).toMatchObject({ planGb: 2, limitGb: 12, renewsOn: "2027-01-10", renewalCycle: "monthly", renewalAddonNet: 1900, refused: null });
    expect(parseStorageAddons({ allowed: false })).toBeNull();
    expect(parseStorageAddons({ ...answer, refused: "DROP TABLE" })?.refused).toBeNull();
  });

  it("is hidden until a size is priced, unless an add-on is held", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(showStorageAddons(a)).toBe(true);
    expect(showStorageAddons({ ...a, sizes: [] })).toBe(true);
    expect(showStorageAddons({ ...a, sizes: [], addon: null })).toBe(false);
  });

  it("works out the limit and whether usage is over it", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(limitWith(a, 50)).toBe(52);
    expect(limitWith(a, null)).toBe(2);
    expect(limitWith({ ...a, planGb: null }, 50)).toBeNull();
    expect(overStorageLimit(a)).toBe(false);
    expect(overStorageLimit({ ...a, limitGb: 2 })).toBe(true);
    expect(overStorageLimit({ ...a, limitGb: null })).toBe(false);
  });

  it("says why the owner cannot choose", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    expect(storageAddonBlockedText({ providerReady: true, addons: a })).toBeNull();
    expect(storageAddonBlockedText({ providerReady: false, addons: a })).toContain("עוד לא זמינה");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, owner: false } })).toContain("הבעלים");
    expect(storageAddonBlockedText({ providerReady: true, addons: { ...a, busy: true } })).toContain("חיוב אחר");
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
    expect(busy).toContain("חיוב אחר");
    // the old choose-only line is not shown beside it
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, busy: true, sizes: [] } })).toBe(busy);
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, busy: true, owner: false } })).toContain("הבעלים");
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, sizes: [], refused: "billing:closed" } })).toBeNull();
    expect(storageAddonNotice({ providerReady: true, addons: { ...a, refused: "billing:cancel_scheduled" } })).toContain("ביטול המנוי");
  });

  it("writes the renewal line", () => {
    const a = parseStorageAddons(answer) as StorageAddons;
    const line = renewalLine(a, (n) => `₪${n / 100}`, (d) => d);
    expect(line).toContain("2027-01-10");
    expect(line).toContain("₪19");
    expect(renewalLine({ ...a, renewalCycle: "annual", renewalAddonNet: 22800 }, (n) => `₪${n / 100}`, (d) => d)).toContain("12 חודשים");
    expect(renewalLine({ ...a, addon: null }, String, String)).toBeNull();
    // a plan with no storage cap: the database answers 0 and the line is hidden
    expect(renewalLine({ ...a, renewalAddonNet: 0 }, String, String)).toBeNull();
  });

  it("reads the platform owner's typed size and price", () => {
    expect(parseStorageAddonGb("10")).toBe(10);
    expect(parseStorageAddonGb("200 GB")).toBe(200);
    expect(parseStorageAddonGb("0")).toBeNull();
    expect(parseStorageAddonGb("10001")).toBeNull();
    expect(parseStorageAddonGb("1.5")).toBeNull();
    expect(parseStorageAddonPrice("19")).toBe(1900);
    expect(parseStorageAddonPrice("₪ 149")).toBe(14900);
    expect(parseStorageAddonPrice("")).toBeNull();
    expect(parseStorageAddonPrice("0")).toBeUndefined();
    expect(parseStorageAddonPrice("19.5")).toBeUndefined();
    expect(parsePlatformStorageAddons({ sizes: [{ gb: 10, price_agorot: null, holders: 2 }, { gb: "x" }] })).toEqual([{ gb: 10, priceAgorot: null, holders: 2 }]);
    expect(parsePlatformStorageAddons(null)).toBeNull();
  });
});
