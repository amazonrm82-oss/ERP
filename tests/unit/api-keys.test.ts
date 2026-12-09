import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  API_KEY_OBJECTS,
  API_KEY_EXPIRY_DAYS,
  apiKeyState,
  cleanKeyName,
  expiryFor,
  readObjects,
  scopeText,
} from "@/features/api-keys/model";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { PLAN_KEY_FALLBACK, PLAN_VALUES } from "@/lib/plan-keys";

function migration(suffix: string): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith(suffix));
  expect(file, suffix).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
}

const sqlList = (text: string) => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

describe("API keys (API-01)", () => {
  const sql = migration("_api_keys.sql");

  it("the objects equal app.api_key_objects() and the table's check", () => {
    const fn = /function app\.api_key_objects\(\)[\s\S]*?array\[([^\]]*)\]/.exec(sql)?.[1];
    expect(fn).toBeDefined();
    expect(sqlList(fn as string)).toEqual([...API_KEY_OBJECTS]);
    const check = /constraint api_keys_objects_known check \([\s\S]*?array\[([^\]]*)\]/.exec(sql)?.[1];
    expect(sqlList(check as string)).toEqual([...API_KEY_OBJECTS]);
  });

  it("pro and up, off by default, and advertised since the API exists (API-02, migration public_api)", () => {
    expect([PLAN_VALUES.personal, PLAN_VALUES.basic, PLAN_VALUES.pro, PLAN_VALUES.business].map((p) => p.features.api_access)).toEqual([false, false, true, true]);
    expect(PLAN_KEY_FALLBACK.features.api_access).toBe(false);
    expect(PLAN_CAPABILITIES.find((item) => item.feature === "api_access")?.built).toBe(true);
  });

  it("names, objects and expiry choices", () => {
    expect(cleanKeyName("  חיבור  ")).toEqual({ ok: true, value: "חיבור" });
    expect(cleanKeyName("   ").ok).toBe(false);
    expect(cleanKeyName("x".repeat(61)).ok).toBe(false);
    for (const bad of ["a\u0007b", "a\u200fb", "a\u202eb", "a\u2066b", "a\ufeffb", "a\u0085b"]) expect(cleanKeyName(bad).ok, JSON.stringify(bad)).toBe(false);
    expect(readObjects(["deal", "lead", "lead"])).toEqual(["lead", "deal"]);
    expect(readObjects([])).toBeNull();
    expect(readObjects(["lead", "invoice"])).toBeNull();
    const now = new Date("2026-12-02T10:00:00Z");
    expect(expiryFor("0", now)).toBeNull();
    expect(expiryFor("30", now)).toBe("2027-01-01T10:00:00.000Z");
    expect(expiryFor("7", now)).toBeUndefined();
    // the longest choice stays within the database's interval '2 years' in every calendar
    expect(Math.max(...API_KEY_EXPIRY_DAYS)).toBe(729);
    expect(sql).toContain("interval '2 years'");
  });

  it("states and scope text", () => {
    const now = new Date("2026-12-02T10:00:00Z");
    expect(apiKeyState({ revokedAt: null, expiresAt: null }, now)).toBe("active");
    expect(apiKeyState({ revokedAt: null, expiresAt: "2026-12-01T00:00:00Z" }, now)).toBe("expired");
    expect(apiKeyState({ revokedAt: "2026-11-01T00:00:00Z", expiresAt: null }, now)).toBe("revoked");
    expect(scopeText({ readOnly: true, objects: ["lead", "deal"] })).toBe("קריאה בלבד · לידים, עסקאות");
  });

  it("the keys migration grants nothing to anon or service_role and deletes nothing (the API checks keys in its own migrations)", () => {
    expect(sql).not.toMatch(/to\s+(anon|service_role)\b/);
    expect(sql).not.toMatch(/^\s*drop\b/im);
    expect(sql).not.toMatch(/delete from/i);
    expect(sql).not.toContain("\\u");
  });
});
