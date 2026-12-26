import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EXTRA_UTM_KEYS } from "@/features/intake/attribution";
import { parseReferralSummary, REFERRAL_SOURCE, referralUrl } from "@/features/referral-links/referral";

const dir = join(__dirname, "../../supabase/migrations");
const SQL = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_referral_links.sql"))!), "utf8");

// RET-04: the shared link is an existing web form with campaign parameters the form already keeps
describe("referral links (RET-04)", () => {
  it("builds the address from the form's token and the code", () => {
    expect(referralUrl("https://mexuzsystem.com/", "abc123", "0123456789abcdef")).toBe(
      "https://mexuzsystem.com/f/abc123?utm_source=referral&utm_id=0123456789abcdef",
    );
    expect(referralUrl("https://x", "abc", "NOTACODE")).toBeNull();
    expect(referralUrl("https://x", "a/b", "0123456789abcdef")).toBeNull();
  });

  it("uses only parameters the intake already keeps, and the database matches the same source and code shape", () => {
    expect((EXTRA_UTM_KEYS as readonly string[]).includes("utm_id")).toBe(true);
    expect(SQL).toContain(`p_utm ->> 'utm_source' = '${REFERRAL_SOURCE}'`);
    expect(SQL).toContain("(p_utm -> 'extra' ->> 'utm_id') ~ '^[0-9a-f]{16}$'");
  });

  it("reads the summary defensively", () => {
    expect(parseReferralSummary({ allowed: true, link_id: "l", code: "c", form_id: "f", leads: 2, contacts: 1 })).toEqual({
      allowed: true,
      linkId: "l",
      code: "c",
      formId: "f",
      leads: 2,
      contacts: 1,
    });
    expect(parseReferralSummary(undefined).allowed).toBe(false);
  });
});
