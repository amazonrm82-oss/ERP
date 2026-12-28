import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  customerLanguageFirst,
  customerTemplateLanguage,
  ENGLISH_SYSTEM_TEMPLATES,
  envelopeLanguage,
  languageMismatchText,
  offersEnglishRestore,
  systemTemplateFor,
  templateLanguageOk,
} from "@/features/message-templates/customer-language";
import { MARKETING_PREFIX_EN } from "@/features/message-templates/envelope";
import { emailPreview } from "@/features/record-email/logic";
import { smsPreview } from "@/features/record-sms/logic";

// HEB-07, owner (679) א: a template's preview on a customer's card is in the customer's language, as the system would
// choose it; the rule mirrors app.template_locale_ok (owner (678) ב, migration _customer_locale_strict_templates.sql).

const t = (id: string, locale: string, extra: Partial<{ noticeKind: string | null; channel: string; isActive: boolean; messageType: string }> = {}) => ({
  id,
  name: id,
  channel: "email",
  messageType: "requested_document",
  locale,
  isActive: true,
  noticeKind: null as string | null,
  ...extra,
});

describe("the customer's template language", () => {
  it("English only for a customer who prefers English; the rule matches the database's", () => {
    expect(customerTemplateLanguage("en")).toBe("en");
    for (const other of [null, undefined, "", "he", "ar", "ru", "fr"]) expect(customerTemplateLanguage(other)).toBe("he");
    // = app.template_locale_ok (021467) on the same pairs as test 464
    const pairs: [string | null, string | null, boolean][] = [
      ["he", null, true],
      ["he", "en", false],
      ["en", "en", true],
      ["en", "he", false],
      ["en", null, false],
      ["ar", "ar", true],
      [null, "en", false],
      [null, null, true],
    ];
    for (const [template, customer, ok] of pairs) expect(templateLanguageOk(template, customerTemplateLanguage(customer)), `${template}/${customer}`).toBe(ok);
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021467_customer_locale_strict_templates.sql"), "utf8");
    expect(sql).toContain("when p_customer_locale is not distinct from 'en' then p_template_locale is not distinct from 'en'");
  });

  it("lists the customer's language first and keeps each group's order", () => {
    const list = [t("a", "he"), t("b", "en"), t("c", "he"), t("d", "en")];
    expect(customerLanguageFirst(list, "en").map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
    expect(customerLanguageFirst(list, "he").map((x) => x.id)).toEqual(["a", "c", "b", "d"]);
  });

  it("swaps a system template for the one in the customer's language, or none", () => {
    const he = t("he", "he", { noticeKind: "document_link" });
    const enOff = t("en-off", "en", { noticeKind: "document_link", isActive: false });
    const en = t("en", "en", { noticeKind: "document_link" });
    const smsEn = t("sms-en", "en", { noticeKind: "document_link", channel: "sms" });
    const list = [he, enOff, smsEn, en];
    expect(systemTemplateFor(list, he, "en")?.id).toBe("en");
    expect(systemTemplateFor(list, he, "he")?.id).toBe("he");
    expect(systemTemplateFor(list, en, "he")?.id).toBe("he");
    // no active English one on this channel: nothing would be sent
    expect(systemTemplateFor([he, enOff, smsEn], he, "en")).toBeNull();
    // a template a person picks is shown as it is
    const mine = t("mine", "he");
    expect(systemTemplateFor(list, mine, "en")?.id).toBe("mine");
  });

  it("says when the picked card template is not in the customer's language", () => {
    expect(languageMismatchText("en", "en")).toBeNull();
    expect(languageMismatchText("he", "he")).toBeNull();
    expect(languageMismatchText("he", "en")).toContain("אנגלית");
    expect(languageMismatchText("en", "he")).toContain("אנגלית");
  });

  it("a card's preview has the envelope in the CUSTOMER's language, whatever the template's (684 ב)", () => {
    const values = { businessName: "Acme", businessPhone: "03-5555555", businessAddress: "Herzl 1" };
    // an English customer: the English envelope, with an English or a Hebrew template
    const english = emailPreview({ messageType: "marketing", subject: "News", body: "Hello" }, values, "en");
    expect(english.subject?.startsWith(MARKETING_PREFIX_EN)).toBe(true);
    const hebrewToEnglish = emailPreview({ messageType: "marketing", subject: "חדשות", body: "שלום" }, values, "en");
    expect(hebrewToEnglish.subject).toBe(`${MARKETING_PREFIX_EN}חדשות`);
    expect(hebrewToEnglish.body).toContain("To unsubscribe: {קישור הסרה}");
    // a Hebrew customer (the default): the Hebrew envelope, also with an English template
    const hebrew = emailPreview({ messageType: "marketing", subject: "חדשות", body: "שלום" }, values);
    expect(hebrew).toEqual(emailPreview({ messageType: "marketing", subject: "חדשות", body: "שלום" }, values, "he"));
    expect(hebrew.subject?.startsWith("פרסומת: ")).toBe(true);
    const englishToHebrew = emailPreview({ messageType: "marketing", subject: "News", body: "Hello" }, values, "he");
    expect(englishToHebrew.subject).toBe("פרסומת: News");
    expect(englishToHebrew.body).toContain("להסרה מרשימת התפוצה: {קישור הסרה}");
    const sms = smsPreview({ messageType: "marketing", body: "שלום" }, values, "en");
    expect(sms.body.startsWith(`${MARKETING_PREFIX_EN}שלום`)).toBe(true);
    expect(smsPreview({ messageType: "marketing", body: "Hello" }, values, "he").body.startsWith("פרסומת: Hello")).toBe(true);
  });

  it("the settings preview's envelope: the picked customer's language, Hebrew with no customer, whatever the template (684 ב)", () => {
    expect(envelopeLanguage("en")).toBe("en");
    expect(envelopeLanguage("he")).toBe("he");
    expect(envelopeLanguage(null)).toBe("he");
    expect(envelopeLanguage(undefined)).toBe("he");
    const source = readFileSync(join(process.cwd(), "src/features/message-templates/components/template-preview.tsx"), "utf8");
    expect(source).toContain("locale: envelopeLanguage(language)");
    expect(source).not.toContain("language ?? template.locale");
  });

  it("the card setups read the customer's language with the user's session and list its templates first", () => {
    for (const file of ["src/features/record-email/queries.ts", "src/features/record-sms/queries.ts"]) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(source, file).toContain("preferred_locale");
      expect(source, file).toContain("customerLanguageFirst(");
      expect(source, file).not.toContain("supabase/service");
    }
  });
});

describe("HEB-07 review 1: adding an English system template back", () => {
  it("the kinds and channels equal app.english_notice_texts", () => {
    // the latest migration that defines app.english_notice_texts (021465's rows, plus 25 and 26 since 021531, owner (789) ב, and 27 and 28 since 021642, CAP-07 double opt-in)
    const dir = join(process.cwd(), "supabase/migrations");
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql") && readFileSync(join(dir, f), "utf8").includes("function app.english_notice_texts()"))
      .sort()
      .at(-1)!;
    const sql = readFileSync(join(dir, latest), "utf8");
    const pairs = [...sql.matchAll(/^\s+\((\d+), '([a-z_]+)', '(sms|email|whatsapp)', '[a-z_]+', '/gm)].map((m) => `${m[2]}/${m[3]}`);
    // 29 and 30 since 021776 (CAL-16, owner (960) ב); 31 and 32 since the NPS survey page (RET-03, owner (977) א); 33 and 34
    // since the ticket satisfaction survey (TKT-05, owner (1031) א)
    expect(pairs.length).toBe(34);
    expect(new Set(ENGLISH_SYSTEM_TEMPLATES.map((e) => `${e.noticeKind}/${e.channel}`))).toEqual(new Set(pairs));
  });

  it("only the first Hebrew system template without an English one offers it", () => {
    const he1 = { id: "1", channel: "sms", locale: "he", noticeKind: "meeting_day" };
    const he2 = { id: "2", channel: "sms", locale: "he", noticeKind: "meeting_day" };
    const heEmail = { id: "3", channel: "email", locale: "he", noticeKind: "meeting_day" };
    const enEmail = { id: "4", channel: "email", locale: "en", noticeKind: "meeting_day" };
    const plain = { id: "5", channel: "sms", locale: "he", noticeKind: null };
    const whatsapp = { id: "6", channel: "whatsapp", locale: "he", noticeKind: "punch_card_low" };
    const list = [he1, he2, heEmail, enEmail, plain, whatsapp];
    expect(offersEnglishRestore(list, he1)).toBe(true);
    expect(offersEnglishRestore(list, he2)).toBe(false);
    expect(offersEnglishRestore(list, heEmail)).toBe(false);
    expect(offersEnglishRestore(list, enEmail)).toBe(false);
    expect(offersEnglishRestore(list, plain)).toBe(false);
    expect(offersEnglishRestore(list, whatsapp)).toBe(false);
  });
});
