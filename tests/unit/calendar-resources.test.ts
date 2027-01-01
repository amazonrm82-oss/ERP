import { describe, expect, it } from "vitest";

import { cleanResourceName, parsePickerAnswer, pickerShown, resourceIdsFromForm } from "@/features/calendar-resources/model";

const ID = "11111111-1111-4111-8111-111111111111";

describe("CAL-17: rooms and equipment", () => {
  it("reads the picker's answer and shows it only when there is something to pick or held", () => {
    const answer = parsePickerAnswer({ enabled: true, resources: [{ id: ID, name: "חדר 1", kind: "room", is_active: true, taken: false, held: false }] });
    expect(answer?.resources[0]).toMatchObject({ name: "חדר 1", kind: "room", isActive: true });
    expect(pickerShown(answer)).toBe(true);
    expect(pickerShown(parsePickerAnswer({ enabled: true, resources: [] }))).toBe(false);
    // without the key a meeting that holds a resource still shows it (to take it off)
    expect(pickerShown(parsePickerAnswer({ enabled: false, resources: [{ id: ID, name: "x", kind: "equipment", is_active: true, taken: false, held: true }] }))).toBe(true);
    expect(pickerShown(parsePickerAnswer({ enabled: false, resources: [{ id: ID, name: "x", kind: "room", is_active: true, taken: false, held: false }] }))).toBe(false);
    expect(parsePickerAnswer({ enabled: true })).toBeNull();
  });

  it("leaves a meeting's resources alone unless the form showed the picker", () => {
    const form = new FormData();
    form.append("resource_ids", ID);
    expect(resourceIdsFromForm(form)).toEqual({ ok: true, ids: null });
    form.append("resources_shown", "1");
    form.append("resource_ids", ID);
    expect(resourceIdsFromForm(form)).toEqual({ ok: true, ids: [ID] });
    const bad = new FormData();
    bad.append("resources_shown", "1");
    bad.append("resource_ids", "nope");
    expect(resourceIdsFromForm(bad)).toEqual({ ok: false });
    const none = new FormData();
    none.append("resources_shown", "1");
    expect(resourceIdsFromForm(none)).toEqual({ ok: true, ids: [] });
  });

  it("names are trimmed, required and at most 80 characters", () => {
    expect(cleanResourceName("  מקרן ")).toEqual({ ok: true, value: "מקרן" });
    expect(cleanResourceName(" ").ok).toBe(false);
    expect(cleanResourceName("א".repeat(81)).ok).toBe(false);
  });
});
