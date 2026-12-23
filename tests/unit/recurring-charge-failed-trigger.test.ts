import { describe, expect, it } from "vitest";

import { TRIGGERS, triggerFeature, triggerFlags, triggerOffered } from "@/features/automations/definitions";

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

  it("mirrors the engine's flag functions", () => {
    expect(latestMigrationText("function app.automation_trigger_flags")).toContain(
      "when p_trigger = 'recurring_charge_failed' then array['recurring_billing', 'recurring_auto_charge', 'payments']",
    );
    expect(latestMigrationText("function app.automation_trigger_feature")).toContain(
      "when p_trigger = 'recurring_charge_failed' then 'recurring_auto_charge'",
    );
  });
});
