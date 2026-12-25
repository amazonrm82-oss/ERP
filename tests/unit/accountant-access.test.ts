import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  accountantPeriod,
  amountCell,
  documentExportRow,
  grantState,
  ledgerRefusal,
  parseAccountantDocuments,
  parseAccountantHome,
  paymentExportRow,
  DOCUMENT_EXPORT_HEADER,
  PAYMENT_EXPORT_HEADER,
} from "@/features/accountant/model";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { dbErrorMessage } from "@/lib/errors";
import { PLAN_VALUES } from "@/lib/plan-keys";

// CHN-03: the accountant's model (answers, export rows, period) and the plan key.

const doc = {
  id: "d1", type: "tax_invoice", number: "1001", date: "2026-03-01", due_date: "2026-03-31", amount: 11700, net: 10000, vat: 1700,
  vat_rate_bp: 1700, currency: "ILS", status: "active", cancelled_at: null, allocation_number: "123456789",
  provider: false, imported: false, proforma_number: null, original_number: null, state: "partial", balance: 5700, files: 1,
  customer: { kind: "company" as const, id: "c1", name: "=חברה", tax_id: "514123454" },
};

describe("accountant's model (CHN-03)", () => {
  it("the plan key: basic and up, and a built capability", () => {
    expect(PLAN_VALUES.personal.features.accountant_access).toBe(false);
    expect(PLAN_VALUES.basic.features.accountant_access).toBe(true);
    expect(PLAN_VALUES.pro.features.accountant_access).toBe(true);
    expect(PLAN_VALUES.business.features.accountant_access).toBe(true);
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "accountant_access")).toMatchObject({ built: true });
  });

  it("every hint the migration raises has a Hebrew message", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const sql = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_accountant_access.sql")) as string), "utf8");
    const hints = [...new Set([...sql.matchAll(/hint = '([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]))];
    expect(hints.length).toBeGreaterThan(5);
    for (const hint of hints) {
      expect(dbErrorMessage({ code: "P0001", hint, message: "" }, "__fallback__"), hint).not.toBe("__fallback__");
    }
  });

  it("parses the answers, and a refusal", () => {
    expect(parseAccountantDocuments({ allowed: false, reason: "mfa" })).toEqual({ allowed: false, reason: "mfa" });
    const ok = parseAccountantDocuments({ allowed: true, from: "2026-01-01", to: "2026-12-31", more: false, documents: [doc] });
    expect(ok.allowed && ok.documents[0].balance).toBe(5700);
    expect(() => parseAccountantDocuments({ allowed: false, reason: "other" })).toThrow();
    expect(parseAccountantHome({ invitations: [], businesses: [{ id: "g", organization_id: "o", name: "עסק", accepted_at: "2026-01-01T00:00:00Z", reason: null }] }).businesses).toHaveLength(1);
    expect(ledgerRefusal({ allowed: false, reason: "none" })).toEqual({ reason: "none" });
    expect(ledgerRefusal({ allowed: true, found: false })).toEqual({ notFound: true });
    expect(ledgerRefusal({ allowed: true, partial: false, lines: [] })).toBeNull();
  });

  it("export rows: plain amounts, Hebrew labels, one cell per header", () => {
    expect(amountCell(11700)).toBe("117.00");
    expect(amountCell(-50)).toBe("-0.50");
    expect(amountCell(null)).toBe("");
    const row = documentExportRow(doc);
    expect(row).toHaveLength(DOCUMENT_EXPORT_HEADER.length);
    expect(row.slice(0, 2)).toEqual(["חשבונית מס", "1001"]);
    expect(row[12]).toBe("57.00");
    // RVW-231: no free text a rep typed (cancel or credit reason, a payment's reference) goes to the accountant
    expect(DOCUMENT_EXPORT_HEADER).not.toContain("סיבת ביטול");
    const pay = {
      id: "p1", paid_on: "2026-03-05", amount: 7000, currency: "ILS", method: "transfer", installments: null,
      status: "recorded", cancelled_at: null, is_advance: false, cheque_number: null, cheque_bank: null,
      cheque_bank_name: null, cheque_branch: null, cheque_due_date: null, cheque_status: null, refunded: 1000, refunds: [],
      allocations: [{ document_type: "tax_invoice", document_number: "1001", amount: 6000 }], files: 0, customer: null,
    };
    const prow = paymentExportRow(pay);
    expect(prow).toHaveLength(PAYMENT_EXPORT_HEADER.length);
    expect(PAYMENT_EXPORT_HEADER).not.toContain("אסמכתא");
    expect(PAYMENT_EXPORT_HEADER).not.toContain("סיבת ביטול");
    expect(prow[6]).toBe("10.00");
    expect(prow[13]).toBe("חשבונית מס 1001 (60.00)");
  });

  it("the period: from the start of last year to today, swapped when reversed, bad dates ignored", () => {
    expect(accountantPeriod("2026-12-23")).toEqual({ from: "2025-01-01", to: "2026-12-23" });
    expect(accountantPeriod("2026-12-23", "2026-06-01", "2026-03-01")).toEqual({ from: "2026-03-01", to: "2026-06-01" });
    expect(accountantPeriod("2026-12-23", "nope", "2026-02-30")).toEqual({ from: "2025-01-01", to: "2026-12-23" });
  });

  it("a grant's state", () => {
    const now = new Date("2026-12-23T10:00:00Z");
    expect(grantState({ accepted_at: null, revoked_at: null, invite_expires_at: "2026-12-30T00:00:00Z" }, now)).toBe("pending");
    expect(grantState({ accepted_at: null, revoked_at: null, invite_expires_at: "2026-12-20T00:00:00Z" }, now)).toBe("expired");
    expect(grantState({ accepted_at: "2026-12-01T00:00:00Z", revoked_at: null, invite_expires_at: "2026-12-20T00:00:00Z" }, now)).toBe("active");
    expect(grantState({ accepted_at: "2026-12-01T00:00:00Z", revoked_at: "2026-12-02T00:00:00Z", invite_expires_at: "2026-12-20T00:00:00Z" }, now)).toBe("ended");
  });
});
