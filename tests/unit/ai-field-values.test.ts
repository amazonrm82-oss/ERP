import { describe, expect, it } from "vitest";

import { AI_VALUES_TEXTS, aiValuesLine, parseAiValuesCleared, parseAiValuesCount } from "@/features/custom-fields/ai-values";

describe("AI values in a sensitive field (owner (815) ב)", () => {
  it("writes the owner's line, one value and a partial count", () => {
    expect(aiValuesLine({ count: 3, more: false })).toBe("AI כתב 3 ערכים בשדה הזה");
    expect(aiValuesLine({ count: 1, more: false })).toBe("AI כתב ערך אחד בשדה הזה");
    expect(aiValuesLine({ count: 1, more: true })).toBe("AI כתב לפחות 1 ערכים בשדה הזה");
    expect(AI_VALUES_TEXTS.button).toBe("ניקוי ערכי AI");
    expect(AI_VALUES_TEXTS.done(1)).toBe("נוקה ערך אחד שנכתב ב-AI.");
    expect(AI_VALUES_TEXTS.more(20000)).toBe("נוקו 20000 ערכים, נשארו עוד, לחצו שוב");
  });

  it("shows nothing unless allowed, sensitive and above zero", () => {
    expect(parseAiValuesCount({ allowed: true, sensitive: true, count: 2, more: false })).toEqual({ count: 2, more: false });
    expect(parseAiValuesCount({ allowed: true, sensitive: true, count: 0, more: false })).toBeNull();
    expect(parseAiValuesCount({ allowed: true, sensitive: false, count: 0, more: false })).toBeNull();
    expect(parseAiValuesCount({ allowed: false })).toBeNull();
    expect(parseAiValuesCount(null)).toBeNull();
    expect(parseAiValuesCount({ allowed: true, sensitive: true, count: "2" })).toBeNull();
  });

  it("reads the cleanup's answer and refuses a broken one", () => {
    expect(parseAiValuesCleared({ cleared: 2, more: false, next_after: null })).toEqual({ cleared: 2, more: false, nextAfter: null });
    expect(parseAiValuesCleared({ cleared: 0, more: true, next_after: "abc" })).toEqual({ cleared: 0, more: true, nextAfter: "abc" });
    expect(parseAiValuesCleared({ cleared: 0, more: true, next_after: null })).toBeNull();
    expect(parseAiValuesCleared({ cleared: -1, more: false })).toBeNull();
    expect(parseAiValuesCleared([])).toBeNull();
  });
});
