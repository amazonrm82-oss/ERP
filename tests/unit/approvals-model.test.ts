import { describe, expect, it } from "vitest";

import {
  approverText,
  parsePercent,
  parseShekels,
  percentText,
  readCustomerChange,
  readInbox,
  readQuoteApprovalState,
  requesterRolesText,
  ruleConditionText,
} from "@/features/approvals/model";
import { approvalDealRequiredMessage, dbErrorMessage } from "@/lib/errors";

describe("the refused won move (owner (574) א)", () => {
  it("says an approval is needed, by the status of the deal's latest request", () => {
    const none = dbErrorMessage({ code: "P0001", hint: "approval:deal_required", details: "none", message: "x" });
    expect(none).toContain("נדרש אישור הנחה לפני סגירה כזכייה");
    expect(none).toContain("בקשו אישור");
    expect(dbErrorMessage({ code: "P0001", hint: "approval:deal_required", details: "pending", message: "x" })).toContain("מחכה לתשובה");
    expect(approvalDealRequiredMessage("declined")).toContain("נדחתה");
    expect(dbErrorMessage({ code: "P0001", hint: "approval:order_required", message: "x" })).toContain("ההזמנה צריכה אישור");
  });
});

describe("a won deal's customer change (owner (644) ב)", () => {
  it("says the change needs an approval, and reads the request's customer", () => {
    expect(dbErrorMessage({ code: "P0001", hint: "approval:deal_customer_required", details: "none", message: "x" })).toContain("החלפת הלקוח דורשת אישור");
    expect(dbErrorMessage({ code: "P0001", hint: "approval:deal_customer_required", details: "pending", message: "x" })).toContain("ממתין לאישור");
    expect(dbErrorMessage({ code: "P0001", hint: "approval:deal_customer_required", details: "declined", message: "x" })).toContain("נדחתה");
    expect(readCustomerChange({ contact_id: "c1", company_id: null })).toEqual({ contactId: "c1", companyId: null, name: null });
    expect(readCustomerChange(null)).toBeNull();
    const state = readQuoteApprovalState({ allowed: true, request: { id: "r", status: "approved", customer_change: { contact_id: "c1", company_id: null } } });
    expect(state?.request?.customerChange).toBe(true);
    const inbox = readInbox({ allowed: true, waiting: [{ id: "r", subject_type: "deal", subject_id: "d", customer_change: { contact_id: null, company_id: "co" } }], mine: [] });
    expect(inbox?.waiting[0].customerChange).toEqual({ contactId: null, companyId: "co", name: null });
  });
});

// APR-01 / APR-02: how the screens read the database's answers and the numbers a person types.
describe("approvals model (APR-01, APR-02)", () => {
  it("reads percents and shekels a person types, within the rule's bounds", () => {
    expect(parsePercent("10")).toBe(1000);
    expect(parsePercent("12.5")).toBe(1250);
    expect(parsePercent("0")).toBe(0);
    expect(parsePercent("99.99")).toBe(9999);
    expect(parsePercent("100")).toBeNull();
    expect(parsePercent("-1")).toBeNull();
    expect(parsePercent("abc")).toBeNull();
    expect(parseShekels("5,000")).toBe(500000);
    expect(parseShekels("12.34")).toBe(1234);
    expect(parseShekels("")).toBeNull();
    expect(parseShekels("1e5")).toBeNull();
  });

  it("writes the percent and the rule's condition in Hebrew", () => {
    expect(percentText(1000)).toBe("10%");
    expect(percentText(1250)).toBe("12.5%");
    expect(percentText(1234)).toBe("12.34%");
    expect(ruleConditionText({ kind: "quote_discount", thresholdBp: 1000, thresholdAgorot: null })).toBe("הנחה כוללת מעל 10%");
    expect(ruleConditionText({ kind: "quote_amount", thresholdBp: null, thresholdAgorot: 500000 })).toContain("סכום ההצעה מעל");
    // owner (1062) ג: a credit rule counts the customer's earlier credits of the last 30 days
    expect(ruleConditionText({ kind: "credit_amount", thresholdBp: null, thresholdAgorot: 100000 })).toContain(
      "כולל זיכויים קודמים של אותו לקוח ב-30 הימים האחרונים",
    );
    expect(ruleConditionText({ kind: "credit_amount", thresholdBp: null, thresholdAgorot: 0 })).toBe("כל חשבונית זיכוי");
    expect(requesterRolesText(["member"])).toBe("עובדים");
    expect(requesterRolesText(["member", "manager"])).toBe("עובדים ומנהלים");
    const names = new Map([["u1", "דנה"]]);
    expect(approverText({ approverKind: "team_manager", approverRole: null, approverUserId: null }, names)).toBe("מנהל הצוות");
    expect(approverText({ approverKind: "role", approverRole: "admin", approverUserId: null }, names)).toBe("מנהל מערכת");
    expect(approverText({ approverKind: "user", approverRole: null, approverUserId: "u1" }, names)).toBe("דנה");
    expect(approverText({ approverKind: "user", approverRole: null, approverUserId: "u2" }, names)).toBe("משתמש שאינו פעיל");
  });

  it("reads public.quote_approval_state and public.approval_inbox, and nothing of another shape", () => {
    expect(readQuoteApprovalState({ allowed: false })).toBeNull();
    expect(readQuoteApprovalState(null)).toBeNull();
    const state = readQuoteApprovalState({
      allowed: true,
      key: true,
      status: "draft",
      editable: true,
      discount_bp: 2000,
      amount_agorot: 11800,
      below_list: true,
      needed: true,
      approved: false,
      can_decide: false,
      steps: [{ rule_id: "r1", kind: "quote_discount", threshold_bp: 1000, approver_kind: "team_manager" }, { kind: "bad" }],
      request: { id: "q1", status: "pending", mine: true, created_at: "2026-11-30T10:00:00Z", changed: false, steps: [] },
    });
    expect(state).toMatchObject({ key: true, needed: true, discountBp: 2000, amountAgorot: 11800, belowList: true, request: { id: "q1", status: "pending", mine: true } });
    expect(state?.steps).toHaveLength(1);
    expect(readInbox({ allowed: false })).toBeNull();
    const inbox = readInbox({
      allowed: true,
      waiting: [{ id: "a", quote_id: "q", changed: true, steps: [] }, { id: "d", subject_type: "deal", subject_id: "x", steps: [] }, { id: "no-subject" }],
      mine: [{ id: "b", quote_id: "q", status: "approved" }],
    });
    expect(inbox?.waiting).toHaveLength(2);
    expect(inbox?.waiting[0]).toMatchObject({ subjectType: "quote", subjectId: "q", title: null, changed: true });
    expect(inbox?.waiting[1]).toMatchObject({ subjectType: "deal", subjectId: "x" });
    expect(inbox?.mine[0]).toMatchObject({ status: "approved" });
  });
});

describe("price-list approvals and who sets a customer's list (owner (575) ב)", () => {
  it("reads a price-list request in the inbox and links to the list's page", async () => {
    const { subjectPath } = await import("@/features/approvals/paths");
    const inbox = readInbox({ allowed: true, waiting: [{ id: "p", subject_type: "price_list", subject_id: "l1", steps: [] }], mine: [] });
    expect(inbox?.waiting[0]).toMatchObject({ subjectType: "price_list", subjectId: "l1" });
    expect(subjectPath("o1", { type: "price_list", id: "l1" })).toBe("/o/o1/settings/price-lists/l1");
  });

  it("says who may set a customer's price list, in Hebrew, with what to do", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "customer_price_list:forbidden", message: "x" });
    expect(text).toContain("מחירון");
    expect(text).toContain("פנו");
  });

  it("a billing form without the price-list field leaves the stored list alone", async () => {
    const { billingFromForm } = await import("@/features/billing/form");
    const without = new FormData();
    without.set("billing_section", "1");
    without.set("billing_name", "שם");
    const left = billingFromForm(without, "contact");
    expect(left.ok && "price_list_id" in left.patch).toBe(false);
    const cleared = new FormData();
    cleared.set("billing_section", "1");
    cleared.set("price_list_id", "");
    const set = billingFromForm(cleared, "company");
    expect(set.ok && set.patch).toMatchObject({ price_list_id: null });
  });
});

describe("the no-approver refusal fits every subject", () => {
  it("does not name a quote, since orders, deals and price lists ask too", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "approval:no_approver", message: "x" });
    expect(text).toContain("אין מי שיכול לאשר את הבקשה");
    expect(text).not.toContain("ההצעה");
    expect(text).toContain("בעלי העסק יכולים לשנות את כללי האישור");
  });
});

describe("a price list is not approved by who changed it (review of 575 ב, item 3)", () => {
  it("says so, and who can approve instead", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "approval:own_change", message: "x" });
    expect(text).toContain("מחירון ששיניתם");
    expect(text).toContain("מאשר אחר");
  });
});

describe("a contact's link to a company with a price list (owner (593) ב)", () => {
  it("says who may change it and what to do, and an import takes it as a row refusal", async () => {
    const text = dbErrorMessage({ code: "P0001", hint: "contact:company_price_list", message: "x" });
    expect(text).toContain("לחברה הזו יש מחירון");
    expect(text).toContain("פנו אליהם");
    const { isValidationRefusal } = await import("@/features/imports/server");
    expect(isValidationRefusal({ code: "P0001", hint: "contact:company_price_list" })).toBe(true);
  });
});

describe("converting a lead into a company with a price list (owner (593) ב, question 594 open)", () => {
  it("has its own message that says what to do", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "lead:convert_company_price_list", message: "x" });
    expect(text).toContain("שם החברה בליד תואם חברה שיש לה מחירון");
    expect(text).toContain("לשנות את שם החברה בליד");
  });
});

describe("a lead's company with a price list (owner (594) ג)", () => {
  it("says who may set it and what to do", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "lead:company_price_list", message: "x" });
    expect(text).toContain("לחברה בשם הזה יש מחירון");
    expect(text).toContain("פנו אליהם");
  });
});

describe("renaming a company tied to a price list (review of 021424)", () => {
  it("says who may and what to do", () => {
    const text = dbErrorMessage({ code: "P0001", hint: "company:price_list_name", message: "x" });
    expect(text).toContain("קשורה למחירון");
    expect(text).toContain("פנו אליהם");
  });
});
