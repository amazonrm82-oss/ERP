import { describe, expect, it } from "vitest";

import { AGREEMENT_SLUGS, AGREEMENT_VERSION, agreementSnapshot } from "@/features/legal/agreement";
import { getLegalDocument, LEGAL_VERSION } from "@/features/legal/documents";
import { FILE_MAX_BYTES } from "@/features/files/types";
import { PLAN_VALUES } from "@/lib/plan-keys";

// Owner's answer 1096 (30 December 2026): a fair use policy as a DRAFT, outside the signed agreement, and no availability commitment.
describe("fair use policy (1096)", () => {
  const doc = getLegalDocument("fair-use")!;
  const text = doc.sections.map((s) => [s.heading, ...s.paragraphs].join("\n")).join("\n");

  it("is a draft with its own version, not part of what users sign", () => {
    expect(doc.title).toBe("מדיניות שימוש הוגן");
    expect(doc.interim).toBe(true);
    expect(doc.version).not.toBe(LEGAL_VERSION);
    expect(AGREEMENT_SLUGS).not.toContain("fair-use");
    expect(AGREEMENT_VERSION).toBe(LEGAL_VERSION);
    expect(agreementSnapshot().map((d) => d.slug)).toEqual(["terms", "privacy", "dpa"]);
  });

  it("promises no availability (no SLA)", () => {
    for (const word of ["SLA", "זמינות של", "99", "התחייבות זמינות", "פיצוי"]) expect(text).not.toContain(word);
  });

  it("states only the code's own numbers", () => {
    expect(FILE_MAX_BYTES).toBe(25 * 1024 * 1024);
    expect(text).toContain("25MB");
    expect(PLAN_VALUES.pro.limits.max_api_requests_per_minute).toBe(60);
    expect(PLAN_VALUES.pro.limits.max_api_requests_per_day).toBe(10000);
    expect(PLAN_VALUES.business.limits.max_api_requests_per_minute).toBe(300);
    expect(PLAN_VALUES.business.limits.max_api_requests_per_day).toBe(100000);
    expect(text).toContain("עד 60 בקשות בדקה לכל מפתח ועד 10,000 בקשות ביום");
    expect(text).toContain("עד 300 בקשות בדקה ועד 100,000 ביום");
    expect(text).toContain("עד 60 פעולות AI בשעה");
    expect(text).toContain("עד 60 אימיילים, 30 הודעות SMS ו-20 הודעות WhatsApp בדקה");
    // where a number depends on the plan, it points to the plan screen
    expect(text).toContain("הגדרות > חבילה ושימוש");
  });
});
