import { describe, expect, it } from "vitest";

import { moneyEntryKind, moneyEntryLabel } from "@/features/activities/money-entries";
import { toDbRule } from "@/features/automations/convert";
import { TRIGGERS, paymentLinkServiceOnly, triggerFlags, triggerOffered } from "@/features/automations/definitions";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import { createFakePaymentProvider, fakeWebhookRequest } from "@/features/payment-links/providers/fake";
import { latestMigrationText } from "./helpers/migrations";

// LNK-05: the failed / abandoned payment link triggers, their service-only send steps, the timeline labels and the fake's
// "opened" event.

const base: Lookups = { statuses: [], sources: [], tags: [], pipelines: [], members: [], teams: [], reasons: [], fields: {}, payments: true, quotes: true, documents: true };
const templates = [
  { id: "00000000-0000-4000-8000-000000000001", name: "שיווק", messageType: "marketing", isActive: true },
  { id: "00000000-0000-4000-8000-000000000002", name: "מסמך", messageType: "requested_document", isActive: true },
];
const store = (trigger: string, templateId: string, lookups: Lookups) =>
  toDbRule(ruleSchema.parse({ name: "כלל", trigger, conditions: [], actions: [{ type: "send_sms", template_id: templateId }] }), lookups);

describe("payment link triggers (LNK-05)", () => {
  it("are deal and contact rules that need payments and payment_links", () => {
    const options = TRIGGERS.filter((t) => t.type === "payment_link_failed" || t.type === "payment_link_abandoned");
    expect(options.map((t) => t.key).sort()).toEqual(["contact:payment_link_abandoned", "contact:payment_link_failed", "deal:payment_link_abandoned", "deal:payment_link_failed"]);
    for (const option of options) {
      expect(triggerFlags(option.type)).toEqual(["payments", "payment_links"]);
      expect(triggerOffered(option, { payments: true })).toBe(false);
      expect(triggerOffered(option, { payments: true, payment_links: true })).toBe(true);
    }
    expect(store("contact:payment_link_failed", templates[1].id, { ...base, sms: true, smsTemplates: templates })).toEqual(
      expect.stringContaining("קישורי תשלום"),
    );
  });

  it("take a service template only (owner (416) א), the engine's rule", () => {
    const lookups: Lookups = { ...base, payment_links: true, sms: true, smsTemplates: templates };
    expect(store("contact:payment_link_abandoned", templates[0].id, lookups)).toEqual(expect.stringContaining("תבנית שירות"));
    expect(store("deal:payment_link_failed", templates[1].id, lookups)).toMatchObject({ trigger_type: "payment_link_failed" });
    // other triggers keep marketing steps
    expect(store("contact:created", templates[0].id, lookups)).toMatchObject({ trigger_type: "created" });
    expect(paymentLinkServiceOnly("payment_link_failed", "collection")).toBeNull();
    expect(paymentLinkServiceOnly("created", "marketing")).toBeNull();
    const sql = latestMigrationText("function app.automations_payment_link_service_check")!;
    expect(sql).toContain("t.message_type not in ('requested_document', 'collection')");
  });

  it("the entries are labelled as payment link events, not user content", () => {
    for (const kind of ["payment_link_failed", "payment_link_expired", "payment_link_abandoned"]) {
      const found = moneyEntryKind("system", kind);
      expect(found).toBe(kind);
      expect(moneyEntryLabel(found!)).toBe("קישור תשלום");
    }
    expect(moneyEntryKind("note", "payment_link_failed")).toBeNull();
    expect(moneyEntryLabel("payment_failed")).toBe("תשלום");
  });

  it("the fake provider's webhook carries a signed 'opened' event", async () => {
    const provider = createFakePaymentProvider();
    const { body, headers } = fakeWebhookRequest({ eventId: "ev_1", providerLinkId: "fake_x", status: "opened" });
    const verdict = await provider.verifyWebhook({ headers, body });
    expect(verdict).toMatchObject({ ok: true, event: { status: "opened", providerLinkId: "fake_x" } });
    const bad = await provider.verifyWebhook({ headers, body: body.replace("opened", "paid") });
    expect(bad.ok).toBe(false);
  });
});
