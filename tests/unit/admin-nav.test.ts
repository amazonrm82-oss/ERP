import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ADMIN_NAV, adminNavFor } from "@/features/platform/nav";

// The platform panel's menu reaches every page of src/app/admin (ADM-01 follow-up: the VAT rates page).
describe("platform admin menu", () => {
  it("links every top-level admin page once", () => {
    const dir = join(process.cwd(), "src/app/admin");
    const pages = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("[") && !entry.name.startsWith("("))
      .map((entry) => `/admin/${entry.name}`);
    const hrefs = ADMIN_NAV.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect([...hrefs].sort()).toEqual(["/admin", ...pages].sort());
  });

  it("names the VAT rates page in Hebrew", () => {
    expect(ADMIN_NAV.find((item) => item.href === "/admin/vat")?.label).toBe('שיעורי מע"מ');
  });
});

describe("platform admin menu per role (ADM-07)", () => {
  it("shows the costs page only to finance and the platform owner", () => {
    const has = (role: Parameters<typeof adminNavFor>[0]) => adminNavFor(role).some((item) => item.href === "/admin/costs");
    expect(has("owner")).toBe(true);
    expect(has("finance")).toBe(true);
    expect(has("support")).toBe(false);
    expect(has("readonly")).toBe(false);
    expect(adminNavFor("support").some((item) => item.href === "/admin/health")).toBe(true);
  });
});

describe("platform admin menu per role (OPS-11)", () => {
  it("shows product usage to the platform owner, support and readonly, not to finance", () => {
    const has = (role: Parameters<typeof adminNavFor>[0]) => adminNavFor(role).some((item) => item.href === "/admin/usage");
    expect([has("owner"), has("support"), has("readonly"), has("finance")]).toEqual([true, true, true, false]);
  });
});
