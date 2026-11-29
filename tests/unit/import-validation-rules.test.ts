import { describe, expect, it } from "vitest";

import { COMPANY_REFUSED, ImportStopped, isValidationRefusal, processChunk, type ImportContext } from "@/features/imports/server";
import { VALIDATION_HINT } from "@/features/validation-rules/rules";

// FLD-11 (534) ב: a validation rule judges an import's rows too; a refused row is reported with the business's own text and
// never fails the rest of its chunk. A plan limit still stops the import.

const RULE_TEXT = "חובה למלא טלפון";
const refusal = { code: "P0001", hint: VALIDATION_HINT, message: "validation rule 1 refused the save", details: RULE_TEXT };

/** The user's session: an insert holding a row without a phone is refused by the rule, as the database's trigger would. */
function fakeSupabase(options: { limitAt?: number; companyRule?: boolean } = {}) {
  const inserts: Array<{ table: string; rows: Array<Record<string, unknown>> }> = [];
  const answer = (table: string, rows: Array<Record<string, unknown>>) => {
    inserts.push({ table, rows });
    if (options.limitAt !== undefined && inserts.length >= options.limitAt) return { error: { code: "P0001", hint: "limit:max_leads", message: "limit" } };
    if (table === "companies" && options.companyRule && rows.some((r) => r.name === "חסומה")) return { error: refusal };
    if (table !== "companies" && rows.some((r) => !r.phone)) return { error: refusal };
    return { error: null };
  };
  const supabase = {
    rpc: async () => ({ data: [], error: null }),
    from: (table: string) => ({
      insert: (rows: Array<Record<string, unknown>> | Record<string, unknown>) => {
        const list = Array.isArray(rows) ? rows : [rows];
        const result = answer(table, list);
        const data = result.error ? null : list.map((r, i) => ({ id: `${table}-${inserts.length}-${i}`, name: r.name }));
        return Object.assign(Promise.resolve(result), { select: async () => ({ data, error: result.error }) });
      },
    }),
  };
  return { supabase, inserts };
}

const lookups = { statuses: new Map(), defaultStatus: "s", sources: new Map(), owners: new Map(), disqualified: new Set<string>(), reasons: new Set<string>() };
const ctxOf = (supabase: unknown, entity: "lead" | "contact", mapping: string[]) =>
  ({ supabase, orgId: "org", userId: "u", entity, mode: "create", mapping, definitions: [], consentDeclared: false }) as unknown as ImportContext;

describe("validation rules in an import (FLD-11, (534) ב)", () => {
  it("tells a rule's refusal from a plan limit", () => {
    expect(isValidationRefusal(refusal)).toBe(true);
    expect(isValidationRefusal({ code: "P0001", hint: "limit:max_leads" })).toBe(false);
    expect(isValidationRefusal({ code: "23505", hint: VALIDATION_HINT })).toBe(false);
  });

  it("a refused row fails alone with the rule's text; the other rows of the chunk are written", async () => {
    const { supabase, inserts } = fakeSupabase();
    const rows = [
      ["דנה", "050-7700001"],
      ["רון", ""],
      ["גלי", "050-7700003"],
    ];
    const outcomes = await processChunk(ctxOf(supabase, "lead", ["full_name", "phone"]), lookups, rows, 1, "job");
    expect(outcomes.map((o) => o.status)).toEqual(["created", "failed", "created"]);
    expect(outcomes[1].message).toBe(RULE_TEXT);
    // the chunk once, then one request per row
    expect(inserts.map((i) => i.rows.length)).toEqual([3, 1, 1, 1]);
  });

  it("a plan limit still stops the whole import", async () => {
    const { supabase } = fakeSupabase({ limitAt: 1 });
    await expect(processChunk(ctxOf(supabase, "lead", ["full_name", "phone"]), lookups, [["דנה", "050-7700001"]], 1, "job")).rejects.toBeInstanceOf(ImportStopped);
  });

  it("a company a rule keeps from being made leaves its contacts without it, each saying why", async () => {
    const { supabase } = fakeSupabase({ companyRule: true });
    const rows = [
      ["דנה", "050-7700001", "חסומה"],
      ["רון", "050-7700002", "פתוחה"],
    ];
    const outcomes = await processChunk(ctxOf(supabase, "contact", ["first_name", "phone", "company"]), lookups, rows, 1, "job");
    expect(outcomes.map((o) => o.status)).toEqual(["created", "created"]);
    expect(outcomes[0].warning).toContain(COMPANY_REFUSED("חסומה", RULE_TEXT));
    expect(outcomes[1].warning ?? "").not.toContain("לא נוצרה");
  });
});
