import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { CAPACITY_MAX, CAPACITY_MIN, capacitySchema, classSchema, ENROLLMENT_STATUSES, fillText } from "@/features/classes/schema";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { PLAN_KEY_FALLBACK } from "@/lib/plan-keys";

const dir = path.join(process.cwd(), "supabase/migrations");
const migration = readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith("_group_classes.sql")) as string), "utf8");

describe("PKG-05: classes", () => {
  it("the closed lists and the capacity mirror the migration", () => {
    expect(migration).toContain(`check (status in (${ENROLLMENT_STATUSES.map((s) => `'${s}'`).join(", ")}))`);
    expect(migration).toContain(`check (capacity is null or capacity between ${CAPACITY_MIN} and ${CAPACITY_MAX}) not valid`);
  });

  it("a new class: a name, a day, an end after the start, a capacity in range", () => {
    const base = { title: "יוגה", meeting_type_id: "", date: "2026-12-30", start_time: "18:00", end_time: "19:00", capacity: "10", location: "" };
    expect(classSchema.parse(base)).toMatchObject({ title: "יוגה", meeting_type_id: null, capacity: 10, location: null });
    expect(classSchema.safeParse({ ...base, end_time: "17:00" }).success).toBe(false);
    expect(classSchema.safeParse({ ...base, capacity: "1" }).success).toBe(false);
    expect(classSchema.safeParse({ ...base, capacity: "501" }).success).toBe(false);
    expect(classSchema.safeParse({ ...base, title: " " }).success).toBe(false);
    expect(capacitySchema.safeParse({ capacity: "2" }).success).toBe(true);
    // owner (964) ב: weekly meetings, 1 (the default) to 52
    expect(classSchema.parse(base).weeks).toBe(1);
    expect(classSchema.parse({ ...base, weeks: "8" }).weeks).toBe(8);
    expect(classSchema.safeParse({ ...base, weeks: "53" }).success).toBe(false);
    expect(classSchema.safeParse({ ...base, weeks: "0" }).success).toBe(false);
  });

  it("how full a class is, in words", () => {
    expect(fillText(8, 10, 0)).toBe("8 מתוך 10");
    expect(fillText(10, 10, 1)).toBe("10 מתוך 10 · ממתין אחד");
    expect(fillText(10, 10, 3)).toBe("10 מתוך 10 · 3 ממתינים");
  });

  it("the key: off in the defaults, on the landing page since the plans hold it (owner (967) ב)", () => {
    expect(PLAN_KEY_FALLBACK.features).toMatchObject({ group_classes: false });
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "group_classes")).toMatchObject({ built: true });
  });
});
