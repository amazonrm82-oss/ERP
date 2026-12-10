import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { legalTranslationLines, pdfFileName, pdfLocaleFields, pdfLocaleFor } from "@/features/customer-locale/pdf";
import { ACCEPTED_REMAKE_SUFFIX } from "@/features/quotes/decision";
import { SENT_REMAKE_SUFFIX } from "@/features/quotes/sent-state";
import { signaturePdfLocale } from "@/features/signatures/pdf";
import { staffCustomerLocale } from "@/features/customer-locale/staff-locale-server";
import { customerTexts } from "@/features/customer-locale/texts";

// HEB-07 (681) ב: what a PDF takes from the customer's language, and how staff paths find that language without a migration.

type Rows = Record<string, Record<string, Record<string, unknown> | "error">>;

/** A stand-in for the person's own client: answers rows by table and id, null for a row the session cannot read. */
function fakeClient(rows: Rows) {
  const reads: string[] = [];
  const client = {
    from(table: string) {
      const filters: Record<string, string> = {};
      const query = {
        select: () => query,
        eq: (column: string, value: string) => {
          filters[column] = value;
          return query;
        },
        maybeSingle: async () => {
          reads.push(`${table}:${filters.id}`);
          const row = rows[table]?.[filters.id];
          if (row === "error") return { data: null, error: { message: "boom" } };
          return { data: row ?? null, error: null };
        },
      };
      return query;
    },
  };
  return { client: client as unknown as Parameters<typeof staffCustomerLocale>[0], reads };
}

describe("HEB-07 (681) ב: the staff paths' customer language", () => {
  it("the named contact decides; else the deal's contact; else the lead; only 'en' leaves Hebrew", async () => {
    const { client } = fakeClient({
      contacts: { c1: { preferred_locale: "en" }, c2: { preferred_locale: "ar" }, c3: { preferred_locale: null } },
      deals: { d1: { contact_id: "c1" }, d2: { contact_id: null } },
      leads: { l1: { preferred_locale: "en" } },
    });
    expect(await staffCustomerLocale(client, "o", { contactId: "c1" })).toBe("en");
    // a language we have no file for, or none, is Hebrew, and the next person is not asked
    expect(await staffCustomerLocale(client, "o", { contactId: "c2", leadId: "l1" })).toBe("he");
    expect(await staffCustomerLocale(client, "o", { contactId: "c3", leadId: "l1" })).toBe("he");
    expect(await staffCustomerLocale(client, "o", { dealId: "d1" })).toBe("en");
    expect(await staffCustomerLocale(client, "o", { dealId: "d2", leadId: "l1" })).toBe("en");
    expect(await staffCustomerLocale(client, "o", {})).toBe("he");
  });

  it("a named contact alone decides: one the session cannot read answers Hebrew, the deal and the lead are not asked", async () => {
    const { client, reads } = fakeClient({
      contacts: { bad: "error" },
      deals: { d1: { contact_id: "hidden" } },
      leads: { l1: { preferred_locale: "en" } },
    });
    expect(await staffCustomerLocale(client, "o", { contactId: "hidden", dealId: "d1", leadId: "l1" })).toBe("he");
    expect(await staffCustomerLocale(client, "o", { contactId: "bad", leadId: "l1" })).toBe("he");
    // a deal's contact the session cannot read answers Hebrew too (the lead is not asked)
    expect(await staffCustomerLocale(client, "o", { dealId: "d1", leadId: "l1" })).toBe("he");
    // a named deal the session cannot read answers Hebrew (the lead is not asked)
    expect(await staffCustomerLocale(client, "o", { dealId: "hiddenDeal", leadId: "l1" })).toBe("he");
    expect(reads).toEqual(["contacts:hidden", "contacts:bad", "deals:d1", "contacts:hidden", "deals:hiddenDeal"]);
  });
});

describe("HEB-07 (681) ב: a PDF's language fields", () => {
  it("Hebrew adds nothing (every Hebrew PDF stays as it was); English turns the page left to right", () => {
    expect(pdfLocaleFields("he")).toEqual({});
    expect(pdfLocaleFields(undefined)).toEqual({});
    const en = pdfLocaleFields("en");
    expect(en.direction).toBe("ltr");
    expect(en.lang).toBe("en-IL");
    expect(en.pageLabel?.(2, 5)).toBe("Page 2 of 5");
  });

  it("a legal translation is two lines in English and nothing in Hebrew", () => {
    expect(legalTranslationLines(customerTexts("he").legal, "x")).toEqual([]);
    const lines = legalTranslationLines(customerTexts("en").legal, "I agree.");
    expect(lines.map((line) => line.text)).toEqual(["Translation (draft): I agree.", "The Hebrew wording is the binding version."]);
  });

  it("a first stored file follows the customer; a remake of a stored file is always Hebrew", () => {
    expect(pdfLocaleFor(false, "en")).toBe("en");
    expect(pdfLocaleFor(false, undefined)).toBe("he");
    expect(pdfLocaleFor(true, "en")).toBe("he");
    expect(pdfLocaleFor(true, "he")).toBe("he");
  });

  it("the remake paths of a quote PDF are written in Hebrew (owner (681) ב: stored PDFs are never made again in another language)", () => {
    const source = readFileSync(join(__dirname, "../../src/features/quotes/pdf-server.ts"), "utf8");
    const body = (name: string) => {
      const start = source.indexOf(`async function ${name}(`);
      const next = source.indexOf("\nexport ", start + 1);
      const next2 = source.indexOf("\nasync function ", start + 1);
      const end = [next, next2].filter((n) => n > 0).sort((a, b) => a - b)[0] ?? source.length;
      return source.slice(start, end);
    };
    // remadeQuoteDocument and remakeLegacyQuotePdf never read the customer's language
    for (const name of ["remadeQuoteDocument", "remakeLegacyQuotePdf"]) {
      expect(body(name), name).not.toMatch(/quoteCustomerLocale|locale/);
    }
    // storeQuotePdf asks pdfLocaleFor with the remake flag
    expect(body("storeQuotePdf")).toContain("pdfLocaleFor(remake,");
    expect(readFileSync(join(__dirname, "../../src/features/orders/pdf-server.ts"), "utf8")).toContain("pdfLocaleFor(remake,");
    // a staff signed-document PDF made again after a privacy erasure changed its text stays Hebrew
    expect(readFileSync(join(__dirname, "../../src/features/signatures/pdf-server.ts"), "utf8")).toContain("pdfLocaleFor(input.source.textErased,");
    // the Hebrew remake words of the language file are the old constants
    expect(customerTexts("he").pdf.remadeAsSent).toBe(SENT_REMAKE_SUFFIX);
    expect(customerTexts("he").pdf.remadeAsAccepted).toBe(ACCEPTED_REMAKE_SUFFIX);
  });

  it("the customer's signed-document PDF takes the database's answer, never anything else", () => {
    expect(signaturePdfLocale({ locale: "en" })).toBe("en");
    expect(signaturePdfLocale({ locale: "he" })).toBe("he");
    expect(signaturePdfLocale({ locale: "fr" })).toBe("he");
    expect(signaturePdfLocale({ locale: "constructor" })).toBe("he");
    expect(signaturePdfLocale({})).toBe("he");
    expect(signaturePdfLocale(null)).toBe("he");
  });

  it("file names keep their old shape", () => {
    expect(pdfFileName('הצעה / "1"')).toBe("הצעה 1.pdf");
  });
});
