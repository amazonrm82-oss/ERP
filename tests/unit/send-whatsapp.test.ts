import { describe, expect, it } from "vitest";

import {
  offeredWhatsappTemplates,
  sendWhatsappAction,
  WHATSAPP_NOT_IN_PLAN,
  WHATSAPP_SERVICE_ONLY,
  WHATSAPP_TEMPLATE_NOT_AUTOMATIC,
  type WhatsappStepTemplate,
} from "@/features/automations/send-whatsapp";

const t = (over: Partial<WhatsappStepTemplate>): WhatsappStepTemplate => ({
  id: "11111111-1111-4111-8111-111111111111",
  name: "t",
  category: "utility",
  status: "approved",
  variables: 2,
  system: false,
  ...over,
});

// (821) א: the builder's mirror of app.automations_whatsapp_step_check
describe("the send_whatsapp step", () => {
  const utility = t({ id: "11111111-1111-4111-8111-111111111111" });
  const promo = t({ id: "22222222-2222-4222-8222-222222222222", category: "marketing" });
  const system = t({ id: "33333333-3333-4333-8333-333333333333", system: true });
  const auth = t({ id: "44444444-4444-4444-8444-444444444444", category: "authentication" });
  const four = t({ id: "55555555-5555-4555-8555-555555555555", variables: 4 });
  const draft = t({ id: "66666666-6666-4666-8666-666666666666", status: "draft" });
  const all = [utility, promo, system, auth, four, draft];

  it("offers approved utility and marketing templates with at most 3 values, never a system one; a payment rule utility only", () => {
    expect(offeredWhatsappTemplates(all).map((x) => x.id)).toEqual([utility.id, promo.id]);
    expect(offeredWhatsappTemplates(all, undefined, true).map((x) => x.id)).toEqual([utility.id]);
    // a saved rule keeps its own
    expect(offeredWhatsappTemplates(all, draft.id).map((x) => x.id)).toContain(draft.id);
  });

  it("saves only what the database accepts", () => {
    const lookups = { whatsapp: true, whatsappTemplates: all };
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id }, lookups)).toEqual({ type: "send_whatsapp", template_id: utility.id });
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id }, { ...lookups, whatsapp: false })).toBe(WHATSAPP_NOT_IN_PLAN);
    expect(typeof sendWhatsappAction("task", "manual", { template_id: utility.id }, lookups)).toBe("string");
    for (const bad of [system, auth, four]) expect(sendWhatsappAction("lead", "manual", { template_id: bad.id }, lookups)).toBe(WHATSAPP_TEMPLATE_NOT_AUTOMATIC);
    expect(sendWhatsappAction("deal", "payment_link_failed", { template_id: promo.id }, lookups)).toBe(WHATSAPP_SERVICE_ONLY);
    expect(sendWhatsappAction("deal", "recurring_charge_failed", { template_id: utility.id }, lookups)).toEqual({ type: "send_whatsapp", template_id: utility.id });
  });
});
