import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  offeredWhatsappTemplates,
  sendWhatsappAction,
  sendWhatsappDraft,
  WHATSAPP_AUTOMATION_FIELD_LABELS,
  WHATSAPP_AUTOMATION_FIELDS,
  WHATSAPP_COLLECTION_NEEDS_PAYMENTS,
  WHATSAPP_FIELDS_INVALID,
  whatsappFieldsFor,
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

// owner (881) ב, (882) ב: the message type and the field of each variable (= app.automations_whatsapp_step_check)
describe("the send_whatsapp step's type and fields", () => {
  const utility = t({ id: "11111111-1111-4111-8111-111111111111", variables: 3 });
  const promo = t({ id: "22222222-2222-4222-8222-222222222222", category: "marketing", variables: 1 });
  const base = { whatsapp: true, whatsappTemplates: [utility, promo] };
  const payer = { ...base, canRecordPayments: true, collection: true, documents: true, payments: true };

  it("collection only on a utility template, for a payment recorder with the keys collection needs", () => {
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id, message_type: "collection" }, payer)).toEqual({
      type: "send_whatsapp",
      template_id: utility.id,
      message_type: "collection",
    });
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id, message_type: "collection" }, { ...payer, canRecordPayments: false })).toBe(
      WHATSAPP_COLLECTION_NEEDS_PAYMENTS,
    );
    expect(typeof sendWhatsappAction("contact", "manual", { template_id: utility.id, message_type: "collection" }, { ...payer, collection: false })).toBe("string");
    expect(sendWhatsappAction("contact", "manual", { template_id: promo.id, message_type: "collection" }, payer)).toBe(WHATSAPP_TEMPLATE_NOT_AUTOMATIC);
    // the default type stores nothing (021637's steps read the same)
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id, message_type: "requested_document" }, payer)).toEqual({
      type: "send_whatsapp",
      template_id: utility.id,
    });
  });

  it("a field of the closed list per variable; the fixed order is stored as none; the deal's name on a deal rule only", () => {
    expect(
      sendWhatsappAction("contact", "manual", { template_id: utility.id, field_1: "first_name", field_2: "business_name", field_3: "owner_name" }, base),
    ).toEqual({ type: "send_whatsapp", template_id: utility.id });
    expect(
      sendWhatsappAction("contact", "manual", { template_id: utility.id, field_1: "full_name", field_2: "today", field_3: "business_phone" }, base),
    ).toEqual({ type: "send_whatsapp", template_id: utility.id, fields: ["full_name", "today", "business_phone"] });
    expect(sendWhatsappAction("contact", "manual", { template_id: utility.id, field_1: "deal_name", field_2: "today", field_3: "today" }, base)).toBe(
      WHATSAPP_FIELDS_INVALID,
    );
    expect(sendWhatsappAction("deal", "manual", { template_id: utility.id, field_1: "deal_name", field_2: "today", field_3: "today" }, base)).toEqual({
      type: "send_whatsapp",
      template_id: utility.id,
      fields: ["deal_name", "today", "today"],
    });
    expect(sendWhatsappAction("lead", "manual", { template_id: utility.id, field_1: "phone", field_2: "today", field_3: "today" }, base)).toBe(
      WHATSAPP_FIELDS_INVALID,
    );
    // only as many as the template's variables
    expect(sendWhatsappAction("lead", "manual", { template_id: promo.id, field_1: "today", field_2: "first_name", field_3: "x" }, base)).toEqual({
      type: "send_whatsapp",
      template_id: promo.id,
      fields: ["today"],
    });
    expect(whatsappFieldsFor("lead")).not.toContain("deal_name");
    expect(sendWhatsappDraft({ type: "send_whatsapp", template_id: utility.id })).toMatchObject({
      message_type: "requested_document",
      field_1: "first_name",
      field_2: "business_name",
      field_3: "owner_name",
    });
  });

  it("the closed list is the migration's", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const file = readdirSync(dir).find((f) => f.endsWith("_whatsapp_automatic_answers.sql"));
    expect(file).toBeDefined();
    const sql = readFileSync(join(dir, file as string), "utf8");
    const body = /function app\.whatsapp_automation_field_keys\(\)[\s\S]*?select array\[([^\]]*)\]/.exec(sql)?.[1] ?? "";
    const keys = [...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(keys).toEqual([...WHATSAPP_AUTOMATION_FIELDS]);
    for (const key of WHATSAPP_AUTOMATION_FIELDS) expect(WHATSAPP_AUTOMATION_FIELD_LABELS[key]).toBeTruthy();
  });
});
