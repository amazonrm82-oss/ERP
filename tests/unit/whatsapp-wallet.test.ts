import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { marginText, parsePackAmounts, parsePlatformWhatsAppPrices } from "@/features/whatsapp-wallet/platform";
import { parseWhatsAppPackQuote, whatsappPurchaseBlockedText } from "@/features/whatsapp-wallet/purchase";
import { parseWhatsAppWallet, shekelText, showWhatsAppWallet, WHATSAPP_CATEGORIES, WHATSAPP_SERVICE_OVERDRAFT, whatsappWalletLine } from "@/features/whatsapp-wallet/wallet";

// WA-06 (owner (751) א): the WhatsApp wallet's mirrors and parsers
const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith("_whatsapp_wallet.sql"));
  expect(file).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
};

describe("WA-06: the wallet's mirrors", () => {
  it("the categories and the overdraft are the migration's", () => {
    const sql = migration();
    const categories = sql.match(/app\.whatsapp_categories\(\) returns text\[\][\s\S]*?as \$\$ select array\[([^\]]+)\] \$\$/);
    expect(categories?.[1].split(",").map((c) => c.trim().replace(/'/g, ""))).toEqual([...WHATSAPP_CATEGORIES]);
    const overdraft = sql.match(/app\.whatsapp_service_overdraft\(\) returns integer[\s\S]*?as \$\$ select (\d+) \$\$/);
    expect(Number(overdraft?.[1])).toBe(WHATSAPP_SERVICE_OVERDRAFT);
    // every check constraint naming the categories lists the same ones
    let seen = 0;
    for (const m of sql.matchAll(/check \((?:category is null or )?category in \(([^)]+)\)/g)) {
      seen += 1;
      expect(m[1].split(",").map((c) => c.trim().replace(/'/g, ""))).toEqual([...WHATSAPP_CATEGORIES]);
    }
    expect(seen).toBe(3);
    // the migration seeds no price
    expect(sql).not.toMatch(/insert into app\.whatsapp_prices[^;]*values \('/i);
  });
});

describe("WA-06: parsing the wallet", () => {
  const raw = {
    allowed: true,
    in_plan: true,
    balance_agorot: 1234.5,
    loaded: true,
    last_load_agorot: 5000,
    low_at_agorot: 1000,
    overdraft_agorot: 500,
    usage: [
      { category: "marketing", messages: 3, amount_agorot: 60, price_agorot: 20 },
      { category: "utility", messages: 0, amount_agorot: 0, price_agorot: null },
      { category: "nope", messages: 1, amount_agorot: 1, price_agorot: 1 },
    ],
    packs: [5000, 20000, "x"],
    movements: [{ kind: "charge", amount_agorot: -20, balance_after: 1234.5, category: "marketing", at: "2026-12-14T10:00:00Z" }],
  };
  it("reads the summary and drops what is malformed", () => {
    const w = parseWhatsAppWallet(raw);
    expect(w).not.toBeNull();
    expect(w?.usage.map((u) => u.category)).toEqual(["marketing", "utility"]);
    expect(w?.usage[1].priceAgorot).toBeNull();
    expect(w?.packs).toEqual([5000, 20000]);
    expect(w?.movements).toHaveLength(1);
    expect(parseWhatsAppWallet({ allowed: false })).toBeNull();
    expect(parseWhatsAppWallet({ allowed: true })).toBeNull();
  });
  it("says the balance in plain Hebrew", () => {
    const w = parseWhatsAppWallet(raw);
    if (!w) throw new Error("parse");
    expect(whatsappWalletLine({ ...w, loaded: false })).toContain("עוד לא נטען");
    expect(whatsappWalletLine({ ...w, balanceAgorot: 0 })).toContain("ריק");
    expect(whatsappWalletLine({ ...w, balanceAgorot: -300 })).toContain("במינוס");
    expect(shekelText(13.5)).toContain("0.135");
    expect(shekelText(5000)).toContain("50");
    // review 5: shown without the inbox while the wallet holds or owes money
    expect(showWhatsAppWallet({ ...w, inPlan: false, loaded: false, balanceAgorot: 0 })).toBe(false);
    expect(showWhatsAppWallet({ ...w, inPlan: false, loaded: true, balanceAgorot: 0 })).toBe(true);
    expect(showWhatsAppWallet({ ...w, inPlan: false, loaded: false, balanceAgorot: -20 })).toBe(true);
    expect(showWhatsAppWallet({ ...w, inPlan: true, loaded: false, balanceAgorot: 0 })).toBe(true);
  });
});

describe("WA-06: buying and the platform's settings", () => {
  it("reads a quote only when its numbers add up", () => {
    expect(parseWhatsAppPackQuote(5000, { allowed: true, amount_agorot: 5000, net_agorot: 5000, vat_rate_bp: 1800, vat_agorot: 900, total_agorot: 5900 })).toMatchObject({
      ok: true,
      totalAgorot: 5900,
    });
    expect(parseWhatsAppPackQuote(5000, { allowed: true, amount_agorot: 5000, net_agorot: 5000, vat_rate_bp: 1800, vat_agorot: 900, total_agorot: 6000 })).toBeNull();
    expect(parseWhatsAppPackQuote(5000, { allowed: true, refused: "billing:whatsapp_pack" })).toEqual({ amount: 5000, ok: false, refused: "billing:whatsapp_pack" });
    expect(parseWhatsAppPackQuote(5000, { allowed: false })).toBeNull();
  });
  it("tells why the owner cannot load now", () => {
    const ok = { amount: 5000, ok: true as const, netAgorot: 5000, vatAgorot: 900, vatRateBp: 1800, totalAgorot: 5900 };
    const base = { providerReady: true, owner: true, hasMethod: true, packs: [5000], offers: [ok] };
    expect(whatsappPurchaseBlockedText(base)).toBeNull();
    expect(whatsappPurchaseBlockedText({ ...base, owner: false })).toContain("הבעלים");
    expect(whatsappPurchaseBlockedText({ ...base, packs: [] })).toContain("לא נקבעו");
    expect(whatsappPurchaseBlockedText({ ...base, hasMethod: false })).toContain("אמצעי תשלום");
    expect(whatsappPurchaseBlockedText({ ...base, offers: [{ amount: 5000, ok: false, refused: "billing:cancel_scheduled" }] })).toContain("ביטול");
  });
  it("reads the load amounts in whole shekels", () => {
    expect(parsePackAmounts("200, 50 ,50")).toEqual([5000, 20000]);
    expect(parsePackAmounts("")).toEqual([]);
    expect(parsePackAmounts("1,2,3,4,5,6")).toBeNull();
    expect(parsePackAmounts("0")).toBeNull();
    expect(parsePackAmounts("12.5")).toBeNull();
    expect(parsePackAmounts("100001")).toBeNull();
  });
  it("reads the platform's prices and shows the margin", () => {
    const p = parsePlatformWhatsAppPrices({
      prices: [{ category: "marketing", meta_cost_agorot: 10, price_agorot: 15, updated_at: null }, { category: "bad" }],
      packs: [5000],
    });
    expect(p?.prices).toHaveLength(1);
    expect(marginText(p!.prices[0])).toBe("מרווח 5 אגורות (50%)");
    expect(marginText({ metaCostAgorot: null, priceAgorot: 15 })).toBeNull();
  });
});
