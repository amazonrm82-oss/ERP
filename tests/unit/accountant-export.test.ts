import { beforeEach, describe, expect, it, vi } from "vitest";

// CHN-03 review: an accountant's export is refused, with a message to narrow the dates, when it would go out cut short.

const answers = vi.hoisted(() => ({ documents: {} as unknown, payments: {} as unknown, ledger: {} as unknown }));

vi.mock("@/lib/auth", () => ({ sessionCheck: async () => ({ ok: true, user: { id: "u", email: null, fullName: null } }) }));
vi.mock("@/features/accountant/queries", () => ({
  getAccountantDocuments: async () => answers.documents,
  getAccountantPayments: async () => answers.payments,
  getAccountantLedger: async () => answers.ledger,
}));

import { exportAccountantList } from "@/features/accountant/export-server";
import { EXPORT_CUT_SHORT_TEXT, exportCutShort } from "@/features/accountant/model";

const ORG = "11111111-1111-4111-8111-111111111111";
const call = (query: string) => exportAccountantList(new Request(`https://x.test/accountant/${ORG}/export?${query}`), ORG);

describe("accountant export (CHN-03 review)", () => {
  beforeEach(() => {
    answers.documents = { allowed: true, from: "2026-01-01", to: "2026-12-31", more: false, documents: [] };
    answers.payments = { allowed: true, from: "2026-01-01", to: "2026-12-31", more: false, payments: [] };
    answers.ledger = {
      allowed: true, partial: false, from: "2026-01-01", to: "2026-12-31", opening: 0, shown_opening: 0, truncated: false,
      debit: 0, credit: 0, closing: 0, open_debt: 0, credit_balance: 0, lines: [], found: true, customer: { kind: "company" },
    };
  });

  it("the rule", () => {
    expect(exportCutShort({ more: false })).toBeNull();
    expect(exportCutShort({ truncated: false })).toBeNull();
    expect(exportCutShort({ more: true })).toBe(EXPORT_CUT_SHORT_TEXT);
    expect(exportCutShort({ truncated: true })).toBe(EXPORT_CUT_SHORT_TEXT);
    expect(EXPORT_CUT_SHORT_TEXT).toContain("קצרו את טווח התאריכים");
  });

  it("a whole list exports; one past the cap is refused", async () => {
    const ok = await call("kind=documents&from=2026-01-01&to=2026-12-31&format=csv");
    expect(ok.status).toBe(200);
    answers.documents = { ...(answers.documents as object), more: true };
    const cut = await call("kind=documents&from=2026-01-01&to=2026-12-31&format=csv");
    expect(cut.status).toBe(422);
    expect(await cut.text()).toBe(EXPORT_CUT_SHORT_TEXT);
    answers.payments = { ...(answers.payments as object), more: true };
    expect((await call("kind=payments&format=xlsx")).status).toBe(422);
  });

  it("a truncated ledger is refused", async () => {
    const customer = `company:${ORG}`;
    expect((await call(`kind=ledger&customer=${customer}`)).status).toBe(200);
    answers.ledger = { ...(answers.ledger as object), truncated: true };
    const cut = await call(`kind=ledger&customer=${customer}`);
    expect(cut.status).toBe(422);
    expect(await cut.text()).toBe(EXPORT_CUT_SHORT_TEXT);
  });
});
