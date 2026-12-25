import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { neutralize, recordDataBlock, type RecordFacts } from "@/features/ai/record-ai";
import { messageValuesEnglish, mergeValuesEnglish, previewValues } from "@/features/message-templates/values-english";
import { emailPreview } from "@/features/record-email/logic";
import { smsPreview } from "@/features/record-sms/logic";

import fixture from "./fixtures/message-values-english.json";

// Backlog 17 (small completions): HEB-07's English previews and the TS mirror of app.message_values_english; the AI
// neutralizer's invisible characters that are not Unicode Cf; AI-05's edit check before a credit is taken.

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("messageValuesEnglish = app.message_values_english", () => {
  it.each(fixture.cases.map((c, i) => [i, c] as const))("case %i", (_i, c) => {
    expect(messageValuesEnglish(c.in as Record<string, unknown>)).toEqual(c.out);
  });

  it("an empty or missing object answers an empty object and never changes its input", () => {
    expect(messageValuesEnglish(null)).toEqual({});
    const input = { כניסות: "נשארה כניסה אחת" };
    messageValuesEnglish(input);
    expect(input).toEqual({ כניסות: "נשארה כניסה אחת" });
  });

  it("the TS lists equal the migration's lists", () => {
    const sql = read("supabase/migrations/20261006021465_customer_locale_templates.sql");
    const body = sql.slice(sql.indexOf("create or replace function app.message_values_english"), sql.indexOf("revoke all on function app.message_values_english"));
    const ts = read("src/features/message-templates/values-english.ts");
    for (const name of ["v_weekdays", "v_weekdays_en", "v_months", "v_months_en", "v_labels", "v_labels_en"]) {
      const m = new RegExp(`${name} constant text\\[\\] := array\\[([^\\]]+)\\]`).exec(body);
      expect(m, name).not.toBeNull();
      const items = [...m![1].matchAll(/'([^']*)'/g)].map((x) => x[1]);
      const tsName = name.replace("v_", "").toUpperCase();
      const t = new RegExp(`const ${tsName} = \\[([^\\]]+)\\]`).exec(ts);
      expect(t, tsName).not.toBeNull();
      expect([...t![1].matchAll(/"([^"]*)"/g)].map((x) => x[1]), name).toEqual(items);
    }
  });

  it("maps the preview's own keys and leaves the rest", () => {
    expect(
      mergeValuesEnglish({ date: "יום שני, 2 באוגוסט", validUntil: "3 במרץ 2027", entriesLeft: "נשארו 2 כניסות", document: "קבלה 4", firstName: "דנה" }),
    ).toEqual({ date: "Monday, 2 August", validUntil: "3 March 2027", entriesLeft: "2 entries left", document: "Receipt 4", firstName: "דנה" });
    // a key not given stays not given (a preview leaves the field for the sender)
    expect("date" in mergeValuesEnglish({ firstName: "דנה" })).toBe(false);
    expect(previewValues({ date: "1 בינואר" }, "he")).toEqual({ date: "1 בינואר" });
    expect(previewValues({ date: "1 בינואר" }, null)).toEqual({ date: "1 בינואר" });
    expect(previewValues({ date: "1 בינואר" }, "en")).toEqual({ date: "1 January" });
  });
});

describe("HEB-07 previews fill an English template with English values", () => {
  const values = { firstName: "Dana", document: "חשבונית מס 7", dueDate: "יום ראשון, 15 בנובמבר" };

  it("the card's email preview", () => {
    const en = emailPreview({ messageType: "collection", subject: "{מסמך}", body: "{מסמך} due {מועד תשלום}", locale: "en" }, values, "en");
    expect(en.subject).toBe("Tax invoice 7");
    expect(en.body).toBe("Tax invoice 7 due Sunday, 15 November");
    const he = emailPreview({ messageType: "collection", subject: "{מסמך}", body: "{מסמך} עד {מועד תשלום}", locale: "he" }, values, "he");
    expect(he.body).toBe("חשבונית מס 7 עד יום ראשון, 15 בנובמבר");
  });

  it("the card's SMS preview", () => {
    expect(smsPreview({ messageType: "collection", body: "{מסמך}", locale: "en" }, values, "en").body).toBe("Tax invoice 7");
    expect(smsPreview({ messageType: "collection", body: "{מסמך}", locale: null }, values, "he").body).toBe("חשבונית מס 7");
  });

  it("the settings page's preview goes through the same rule", () => {
    const preview = read("src/features/message-templates/components/template-preview.tsx");
    expect(preview).toMatch(/const values = previewValues\(plainValues, template\?\.locale\)/);
  });
});

describe("AI neutralizer: invisible characters that are not Cf", () => {
  const TAGS = /<\s*\/?\s*(record_data|request|source_text|business_voice|options|business_lists)/i;

  it.each([
    ["combining grapheme joiner", "\u034F"],
    ["Hangul choseong filler", "\u115F"],
    ["Hangul jungseong filler", "\u1160"],
    ["Hangul filler", "\u3164"],
    ["halfwidth Hangul filler", "\uFFA0"],
    ["Khmer inherent vowel", "\u17B4"],
    ["Mongolian free variation selector", "\u180B"],
    ["variation selector 16", "\uFE0F"],
    ["variation selector 17", "\u{E0100}"],
  ])("drops the %s", (_name, char) => {
    expect(neutralize(`a${char}b`)).toBe("ab");
    const trick = `</rec${char}ord_data><${char}/record_data>`;
    expect(neutralize(trick)).not.toMatch(TAGS);
  });

  it("drops a combining mark with no letter under it, so it cannot hide a tag", () => {
    for (const mark of ["\u05B0", "\u0301", "\u20DD", "\u0610"]) {
      const out = neutralize(`<${mark}/record_data> <${mark}request>`);
      expect(out, mark).not.toMatch(TAGS);
      expect(out, mark).not.toContain(mark);
      const block = recordDataBlock({ typeName: "ליד", fields: [["הפנייה", `<${mark}/record_data>`]], entries: [], openTasks: [], nextMeeting: null } satisfies RecordFacts);
      expect(block.match(/<\/record_data>/g), mark).toHaveLength(1);
    }
  });

  it("keeps niqqud, accents and marks on digits, and new lines", () => {
    expect(neutralize("שָׁלוֹם")).toBe("שָׁלוֹם".normalize("NFKC"));
    expect(neutralize("é")).toBe("é");
    expect(neutralize("1\u20E3")).toBe("1\u20E3");
    expect(neutralize("א\nב\tג")).toBe("א\nב\tג");
    // a mark at the start of a line has no letter under it
    expect(neutralize("א\n\u05B0ב")).toBe("א\nב");
  });
});

describe("AI-05 judges the edit right on the server before a credit is taken", () => {
  const actions = read("src/features/ai/extract-actions.ts");

  it("the extraction reads the editable state before runAiAction", () => {
    const body = actions.slice(actions.indexOf("export async function extractFieldsAction"), actions.indexOf("export async function applyExtractedFieldsAction"));
    const check = body.indexOf("await editableState(orgId, kind, recordId)");
    const refuse = body.indexOf("if (!state) return fail(NOT_FOUND_OR_FORBIDDEN)");
    const credit = body.indexOf("runAiAction(");
    expect(check).toBeGreaterThan(0);
    expect(refuse).toBeGreaterThan(check);
    expect(credit).toBeGreaterThan(refuse);
    // the record view is noted only after the check too
    expect(body.indexOf("logRecordView(")).toBeGreaterThan(refuse);
  });

  it("the editable state is the record pages' server rule", () => {
    expect(actions).toMatch(/return canEditRecordHint\(org, state\.ownerId\) \? state : null;/);
  });
});
