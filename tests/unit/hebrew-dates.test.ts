import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { hebrewAnniversary, hebrewDate, hebrewDateText, hebrewYearNumeral } from "@/features/calendar-days/holidays";
import { withHebrewDate } from "@/features/custom-fields/values";
import { BIRTH_DATE_HEBREW_ONLY, dateTriggerChoices, dateTriggerConfig, dateTriggerDraft, describeDateTrigger, HEBREW_DATES_MISSING } from "@/features/automations/date-trigger";

const FIXTURE = JSON.parse(readFileSync(join(__dirname, "fixtures/hebrew-anniversary.json"), "utf8")) as Array<{
  day: string;
  year: number;
  expect: string | null;
}>;

// HEB-04: the Hebrew date beside the Gregorian one, and the day a date comes round by the Hebrew calendar
describe("Hebrew dates (HEB-04)", () => {
  it("hebrewAnniversary() answers the shared fixture (app.hebrew_anniversary answers it in test 557)", () => {
    expect(FIXTURE.length).toBeGreaterThan(50);
    for (const row of FIXTURE) expect(hebrewAnniversary(row.day, row.year), `${row.day} in ${row.year}`).toBe(row.expect);
  });

  it("an anniversary keeps the Hebrew day and month, by the stated Adar and 30th rules", () => {
    for (const row of FIXTURE) {
      if (!row.expect) continue;
      const from = hebrewDate(row.day)!;
      const to = hebrewDate(row.expect)!;
      expect(to.year).toBe(row.year);
      const month = from.month === 6 && !to.leap ? 7 : from.month;
      expect(to.month).toBe(month);
      expect(to.day === from.day || (from.day === 30 && to.day === 29)).toBe(true);
    }
    // never in the date's own Hebrew year or before it
    const own = hebrewDate("2026-01-01")!.year;
    expect(hebrewAnniversary("2026-01-01", own)).toBeNull();
    expect(hebrewAnniversary("2026-01-01", own - 1)).toBeNull();
    expect(hebrewAnniversary("not a day", own + 1)).toBeNull();
  });

  it("the Hebrew year and the full Hebrew date in letters", () => {
    expect(hebrewYearNumeral(5787)).toBe("תשפ״ז");
    expect(hebrewYearNumeral(5715)).toBe("תשט״ו");
    expect(hebrewYearNumeral(5716)).toBe("תשט״ז");
    expect(hebrewYearNumeral(5800)).toBe("ת״ת");
    expect(hebrewDateText("2026-10-26")).toBe("ט״ו בחשוון תשפ״ז");
    expect(hebrewDateText("2027-03-23")).toBe("י״ד באדר ב׳ תשפ״ז");
    expect(hebrewDateText("bad")).toBe("");
    expect(withHebrewDate("26.10.2026", "2026-10-26")).toBe("26.10.2026 (ט״ו בחשוון תשפ״ז)");
    expect(withHebrewDate("x", "bad")).toBe("x");
  });

  it("the date rule by the Hebrew calendar needs the plan key, and reads back", () => {
    const lookups = { fields: {}, hebrewDates: true };
    expect(dateTriggerConfig("contact", { field: "birth_date", direction: "on", calendar: "hebrew" }, lookups)).toEqual({
      field: "birth_date",
      days: 0,
      direction: "after",
      calendar: "hebrew",
    });
    expect(dateTriggerConfig("contact", { field: "birth_date", direction: "on", calendar: "hebrew" }, { fields: {} })).toBe(HEBREW_DATES_MISSING);
    // a Gregorian birth date rule is the birthday trigger's (review 4)
    expect(dateTriggerConfig("contact", { field: "birth_date", direction: "on" }, lookups)).toBe(BIRTH_DATE_HEBREW_ONLY);
    expect(dateTriggerChoices("contact", lookups, { hebrew: false }).map((c) => c.key)).not.toContain("birth_date");
    expect(dateTriggerChoices("contact", lookups, { hebrew: true }).map((c) => c.key)).toContain("birth_date");
    expect(dateTriggerConfig("contact", { field: "created_at", direction: "on" }, { fields: {} })).toEqual({ field: "created_at", days: 0, direction: "after" });
    expect(dateTriggerDraft({ field: "birth_date", days: 3, direction: "before", calendar: "hebrew" })).toMatchObject({ hebrew: true, direction: "before" });
    expect(describeDateTrigger("contact", { field: "birth_date", days: 0, direction: "after", calendar: "hebrew" }, lookups)).toBe(
      "ביום תאריך הלידה (לפי התאריך העברי, כל שנה)",
    );
  });

  it("the migration's date fields list equals DATE_TRIGGER_FIELDS (a contact's birth date joined both)", () => {
    const dir = join(__dirname, "../../supabase/migrations");
    const sql = readFileSync(join(dir, "20261006021666_hebrew_dates.sql"), "utf8");
    expect(sql).toContain("when 'contact' then array['created_at', 'birth_date']");
  });
});
