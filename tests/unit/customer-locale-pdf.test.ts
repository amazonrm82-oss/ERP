import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { keptPdfLocale, legalTranslationLines, PDF_LOCALE_HEADER, pdfFileName, pdfLocaleFields, pdfLocaleFor } from "@/features/customer-locale/pdf";
import { ACCEPTED_REMAKE_SUFFIX } from "@/features/quotes/decision";
import { SENT_REMAKE_SUFFIX } from "@/features/quotes/sent-state";
import { signaturePdfLocale } from "@/features/signatures/pdf";
import { keptDocumentPdfLocale, staffCustomerLocale } from "@/features/customer-locale/staff-locale-server";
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

  it("owner (690) ב: a first stored file follows the customer; a remake is made in the language its file was made in", () => {
    expect(pdfLocaleFor(false, "en")).toBe("en");
    expect(pdfLocaleFor(false, undefined)).toBe("he");
    expect(pdfLocaleFor(false, "he", "en")).toBe("he");
    // a remake: the kept language, whatever the customer prefers today
    expect(pdfLocaleFor(true, "he", "en")).toBe("en");
    expect(pdfLocaleFor(true, "en", "he")).toBe("he");
    // nothing kept (a file made before 021471), or a language we have no file for: Hebrew
    expect(pdfLocaleFor(true, "en")).toBe("he");
    expect(pdfLocaleFor(true, "en", null)).toBe("he");
    expect(pdfLocaleFor(true, "en", "fr")).toBe("he");
    expect(pdfLocaleFor(true, "en", "constructor")).toBe("he");
    expect(keptPdfLocale("en")).toBe("en");
    expect(keptPdfLocale(undefined)).toBe("he");
  });

  it("the kept language is read with the person's own session; only a real answer counts, an error or a throw is null", async () => {
    const calls: unknown[] = [];
    const answer = (result: unknown) =>
      ({
        rpc: async (name: string, args: unknown) => {
          calls.push({ name, args });
          if (result instanceof Error) throw result;
          return result;
        },
      }) as unknown as Parameters<typeof keptDocumentPdfLocale>[0];
    expect(await keptDocumentPdfLocale(answer({ data: "en", error: null }), "o", { quoteId: "q" })).toBe("en");
    expect(calls[0]).toEqual({ name: "pdf_kept_locale", args: { p_org: "o", p_quote: "q", p_order: null, p_signature_document: null } });
    // 'he' is the database's "none kept"; a language we have no file for reads as Hebrew
    expect(await keptDocumentPdfLocale(answer({ data: "he", error: null }), "o", { orderId: "x" })).toBe("he");
    expect(await keptDocumentPdfLocale(answer({ data: "fr", error: null }), "o", { orderId: "x" })).toBe("he");
    // review 1: an unreadable document (null), an error or a throw is not an answer: the remake makes nothing
    expect(await keptDocumentPdfLocale(answer({ data: null, error: null }), "o", { orderId: "x" })).toBeNull();
    expect(await keptDocumentPdfLocale(answer({ data: "en", error: { message: "boom" } }), "o", { signatureDocumentId: "s" })).toBeNull();
    expect(await keptDocumentPdfLocale(answer(new Error("down")), "o", { quoteId: "q" })).toBeNull();
  });

  it("the remake paths read the kept language, and every writer sends the rendered language to the database", () => {
    const read = (path: string) => readFileSync(join(__dirname, "../../src/features", path), "utf8");
    const quotes = read("quotes/pdf-server.ts");
    const body = (name: string) => {
      const start = quotes.indexOf(`async function ${name}(`);
      const next = quotes.indexOf("\nexport ", start + 1);
      const next2 = quotes.indexOf("\nasync function ", start + 1);
      const end = [next, next2].filter((n) => n > 0).sort((a, b) => a - b)[0] ?? quotes.length;
      return quotes.slice(start, end);
    };
    // the remade document never asks the customer's language today; its callers pass the kept one
    expect(body("remadeQuoteDocument")).not.toMatch(/quoteCustomerLocale|staffCustomerLocale/);
    expect(body("remakeLegacyQuotePdf")).toContain("keptDocumentPdfLocale(");
    expect(body("remakeLegacyQuotePdf")).not.toMatch(/quoteCustomerLocale/);
    expect(body("storeQuotePdf")).toContain("keptDocumentPdfLocale(");
    expect(read("orders/pdf-server.ts")).toContain("keptDocumentPdfLocale(");
    expect(read("signatures/pdf-server.ts")).toMatch(/if \(source\.textErased\) \{\s*const kept = await keptDocumentPdfLocale\(/);
    // review 1: an unreadable kept language stops every remake path, nothing is written
    expect(body("remakeLegacyQuotePdf")).toContain("if (locale === null) return false;");
    expect(body("storeQuotePdf")).toContain("if (remake && kept === null) return { ok: false, message: NOT_MADE };");
    expect(read("orders/pdf-server.ts")).toContain("if (remake && kept === null) return { ok: false, message: NOT_MADE };");
    expect(read("signatures/actions.ts")).toContain("if (locale === null) return fail(");
    expect(read("in-person-signing/actions.ts")).toContain("locale === null ? null : await writeSignedDocumentPdfAsServer(");
    // the four staff writers send the language in the header the database reads; the customer's writers never do
    for (const [file, rpc] of [
      ["quotes/pdf-store-server.ts", "quote_pdf_store"],
      ["quotes/signed-pdf-server.ts", "quote_signed_pdf_store"],
      ["orders/pdf-store-server.ts", "order_pdf_store"],
      ["signatures/pdf-server.ts", "signature_pdf_store"],
    ]) {
      expect(read(file), file).toMatch(new RegExp(`rpc\\("${rpc}", \\{ \\.\\.\\.args, p_path: path \\}\\)\\.setHeader\\(PDF_LOCALE_HEADER, input\\.locale\\)`));
    }
    // review 3: the customer writers send the language they rendered; the database keeps it only when it agrees
    expect(read("quotes/signed-pdf-server.ts")).toContain('rpc("quote_signed_pdf_public_store", { ...args, p_path: path }).setHeader(PDF_LOCALE_HEADER, locale ?? "he")');
    expect(read("signatures/pdf-server.ts")).toContain('rpc("signature_pdf_public_store", { ...args, p_path: path }).setHeader(PDF_LOCALE_HEADER, locale)');
    expect(PDF_LOCALE_HEADER).toBe("x-crm-pdf-locale");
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
