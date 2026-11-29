import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { branchChoices, branchFromForm, branchName, BRANCHES_MAX, cleanBranchName, cleanBranchText, hoursLines } from "@/features/branches/model";
import { WEEKDAYS } from "@/features/profile/working-hours";

const dir = path.resolve(__dirname, "../../supabase/migrations");
const migration = (suffix: string) => readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith(suffix)) as string), "utf8");

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
};

describe("branches (BRN-01)", () => {
  it("cleans a name and the optional texts as the database does", () => {
    expect(cleanBranchName("  תל אביב ")).toEqual({ ok: true, value: "תל אביב" });
    expect(cleanBranchName("").ok).toBe(false);
    expect(cleanBranchName("א".repeat(81)).ok).toBe(false);
    expect(cleanBranchName("שורה\nשנייה").ok).toBe(false);
    expect(cleanBranchText(" ", 300, "הכתובת")).toEqual({ ok: true, value: null });
    expect(cleanBranchText("x".repeat(31), 30, "הטלפון").ok).toBe(false);
  });

  it("reads the branch of a record form only when the form has the field", () => {
    expect(branchFromForm(form({}))).toEqual({ ok: true, patch: {} });
    expect(branchFromForm(form({ branch_id: "" }))).toEqual({ ok: true, patch: { branch_id: null } });
    const id = "6F9619FF-8B86-D011-B42D-00C04FC964FF";
    expect(branchFromForm(form({ branch_id: id }))).toEqual({ ok: true, patch: { branch_id: id.toLowerCase() } });
    expect(branchFromForm(form({ branch_id: "nope" })).ok).toBe(false);
  });

  it("offers the active branches and keeps a record's switched-off one", () => {
    const options = [
      { id: "a", name: "צפון", isActive: true },
      { id: "b", name: "דרום", isActive: false },
    ];
    expect(branchChoices(options, null)).toEqual([{ value: "a", label: "צפון" }]);
    expect(branchChoices(options, "b")).toEqual([
      { value: "a", label: "צפון" },
      { value: "b", label: "דרום (כבוי)" },
    ]);
    expect(branchName(options, "b")).toBe("דרום");
    expect(branchName(options, null)).toBeNull();
    expect(branchName(options, "zzz")).toBeNull();
  });

  it("writes the weekly hours as lines", () => {
    expect(hoursLines(null, WEEKDAYS)).toEqual([]);
    expect(hoursLines({ mon: [{ start: "09:00", end: "13:00" }, { start: "16:00", end: "19:00" }], sun: [{ start: "08:00", end: "12:00" }] }, WEEKDAYS)).toEqual([
      "ראשון: 08:00-12:00",
      "שני: 09:00-13:00, 16:00-19:00",
    ]);
  });

  it("keeps the limits of the migration", () => {
    const sql = migration("_branches.sql");
    expect(sql).toContain(`>= ${BRANCHES_MAX} then`);
    expect(sql).toContain("char_length(name) between 1 and 80");
    expect(sql).toContain("char_length(address) between 1 and 300");
    expect(sql).toContain("char_length(phone) between 1 and 30");
  });
});
