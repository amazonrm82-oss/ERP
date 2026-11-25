import { describe, expect, it } from "vitest";

import { rowActions } from "@/features/money-waiting/row-actions";

// MNY-02: the action of a row of "כסף שמחכה", the best one first
describe("money waiting row actions (MNY-02)", () => {
  const base = { kind: "lead" as const, ownerId: "u1", phoneE164: "+972501234567", canWrite: true, canReassign: true };

  it("a record with no owner is handed to a rep first", () => {
    expect(rowActions({ ...base, ownerId: null })).toEqual(["assign", "task", "whatsapp"]);
    expect(rowActions({ ...base, kind: "deal", ownerId: null })[0]).toBe("assign");
  });

  it("an unanswered lead with a phone gets WhatsApp first", () => {
    expect(rowActions(base)).toEqual(["whatsapp", "task", "assign"]);
  });

  it("a deal gets a task for its next step first", () => {
    expect(rowActions({ ...base, kind: "deal" })).toEqual(["task", "whatsapp", "assign"]);
  });

  it("a debt row offers the reminder or payment link first; the collection reminder replaces the plain WhatsApp (wave 3)", () => {
    const debt = { ...base, kind: "contact" as const, reminder: true };
    expect(rowActions({ ...debt, collect: { reminder: true, link: true } })).toEqual(["collect", "task", "assign"]);
    // a payment link only: the plain WhatsApp stays
    expect(rowActions({ ...debt, collect: { reminder: false, link: true } })).toEqual(["collect", "task", "whatsapp", "assign"]);
    // neither tool: as before
    expect(rowActions({ ...debt, collect: { reminder: false, link: false } })).toEqual(["whatsapp", "task", "assign"]);
    // a debt with no owner is still handed to a rep first
    expect(rowActions({ ...debt, ownerId: null, collect: { reminder: true, link: false } })[0]).toBe("assign");
    expect(rowActions({ ...debt, canWrite: false, collect: { reminder: true, link: true } })).toEqual([]);
  });

  it("only what the user may do", () => {
    expect(rowActions({ ...base, canWrite: false })).toEqual([]);
    // a rep cannot hand a record to someone else; without a phone there is no WhatsApp
    expect(rowActions({ ...base, ownerId: null, canReassign: false, phoneE164: null })).toEqual(["task"]);
  });
});
