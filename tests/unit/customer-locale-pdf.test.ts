import { describe, expect, it } from "vitest";

import { legalTranslationLines, pdfFileName, pdfLocaleFields } from "@/features/customer-locale/pdf";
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

  it("an unreadable contact counts as not found; a read error answers Hebrew at once", async () => {
    const { client, reads } = fakeClient({ contacts: { bad: "error" }, leads: { l1: { preferred_locale: "en" } } });
    expect(await staffCustomerLocale(client, "o", { contactId: "hidden", leadId: "l1" })).toBe("en");
    expect(await staffCustomerLocale(client, "o", { contactId: "bad", leadId: "l1" })).toBe("he");
    expect(reads).toEqual(["contacts:hidden", "leads:l1", "contacts:bad"]);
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

  it("file names keep their old shape", () => {
    expect(pdfFileName('הצעה / "1"')).toBe("הצעה 1.pdf");
  });
});
