import { describe, expect, it } from "vitest";

import { paymentLinkServiceOnly, serviceOnlyTrigger, TRIGGERS, triggerFeature, triggerFlags, triggerOffered } from "@/features/automations/definitions";
import { STEP_WARNINGS } from "@/features/automations/describe";

import { latestMigrationText } from "./helpers/migrations";

// AUT-04 follow-up: the "recurring charge failed" trigger, offered on deals and contacts only with the module's three keys,
// mirroring the engine's app.automation_trigger_flags / app.automation_trigger_feature.
describe("recurring charge failed trigger", () => {
  const options = TRIGGERS.filter((t) => t.type === "recurring_charge_failed");

  it("is offered on deals and contacts, labelled in Hebrew", () => {
    expect(options.map((t) => t.entity).sort()).toEqual(["contact", "deal"]);
    for (const option of options) expect(option.label).toContain("חיוב חוזר נכשל");
  });

  it("needs recurring_billing, recurring_auto_charge and payments", () => {
    expect(triggerFeature("recurring_charge_failed")).toBe("recurring_auto_charge");
    expect(triggerFlags("recurring_charge_failed")).toEqual(["recurring_billing", "recurring_auto_charge", "payments"]);
    const deal = options.find((t) => t.entity === "deal")!;
    expect(triggerOffered(deal, { recurring_billing: true, recurring_auto_charge: true })).toBe(false);
    expect(triggerOffered(deal, { recurring_billing: true, recurring_auto_charge: true, payments: true })).toBe(true);
    expect(triggerOffered(deal, {}, deal.key)).toBe(true);
  });

  it("(836) ד: the final failure is its own trigger, on deals and contacts, with the same keys", () => {
    const finals = TRIGGERS.filter((t) => t.type === "recurring_charge_failed_final");
    expect(finals.map((t) => t.entity).sort()).toEqual(["contact", "deal"]);
    for (const option of finals) expect(option.label).toContain("חיוב חוזר נכשל סופית");
    expect(triggerFlags("recurring_charge_failed_final")).toEqual(["recurring_billing", "recurring_auto_charge", "payments"]);
  });

  it("(836) ד: a send step takes a service template only", () => {
    for (const type of ["recurring_charge_failed", "recurring_charge_failed_final"] as const) {
      expect(serviceOnlyTrigger(type)).toBe(true);
      expect(paymentLinkServiceOnly(type, "collection")).toBeNull();
      expect(paymentLinkServiceOnly(type, "requested_document")).toBeNull();
      expect(paymentLinkServiceOnly(type, "marketing")).toContain("חיוב חוזר");
    }
    expect(serviceOnlyTrigger("created")).toBe(false);
    expect(paymentLinkServiceOnly("created", "marketing")).toBeNull();
    expect(STEP_WARNINGS["a recurring charge rule sends a service template only"]).toBeTruthy();
    expect(latestMigrationText("function app.automations_recurring_charge_service_check")).toContain(
      "t.message_type not in ('requested_document', 'collection')",
    );
  });

  it("mirrors the engine's flag functions", () => {
    expect(latestMigrationText("function app.automation_trigger_flags")).toContain(
      "when p_trigger in ('recurring_charge_failed', 'recurring_charge_failed_final') then array['recurring_billing', 'recurring_auto_charge', 'payments']",
    );
    expect(latestMigrationText("function app.automation_trigger_feature")).toContain(
      "when p_trigger in ('recurring_charge_failed', 'recurring_charge_failed_final') then 'recurring_auto_charge'",
    );
  });
});
