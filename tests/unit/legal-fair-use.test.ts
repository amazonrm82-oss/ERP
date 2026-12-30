import { describe, expect, it } from "vitest";

import { AGREEMENT_SLUGS, AGREEMENT_VERSION, agreementSnapshot } from "@/features/legal/agreement";
import { getLegalDocument, LEGAL_VERSION } from "@/features/legal/documents";
import { FILE_MAX_BYTES } from "@/features/files/types";
import { PLAN_VALUES } from "@/lib/plan-keys";

import { latestMigration } from "./helpers/migrations";

/** The body of the latest definition of an app function, from the migrations. */
function latestBody(name: string): string {
  const head = `create or replace function app.${name}(`;
  const found = latestMigration(head);
  if (!found) throw new Error(`no migration defines app.${name}`);
  const from = found.sql.lastIndexOf(head);
  return found.sql.slice(from, found.sql.indexOf("$$;", from));
}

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

  it("claims no place in the terms and no circumvention ban on several API keys", () => {
    expect(text).not.toContain("חלק מתנאי השימוש");
    expect(text).toContain("ואינה משנה את תנאי השימוש");
    expect(text).not.toContain("מפתחות API לאותו שימוש");
  });

  it("promises no availability (no SLA)", () => {
    for (const word of ["SLA", "זמינות של", "99", "התחייבות זמינות", "פיצוי"]) expect(text).not.toContain(word);
  });

  it("states only the code's own numbers", () => {
    expect(text).toContain(`עד ${FILE_MAX_BYTES / (1024 * 1024)}MB`);
    const n = (v: number | boolean | null | undefined) => Number(v).toLocaleString("en-US");
    const pro = PLAN_VALUES.pro.limits;
    const business = PLAN_VALUES.business.limits;
    expect(text).toContain(`עד ${n(pro.max_api_requests_per_minute)} בקשות בדקה לכל מפתח ועד ${n(pro.max_api_requests_per_day)} בקשות ביום לכל עסק`);
    expect(text).toContain(`עד ${n(business.max_api_requests_per_minute)} בקשות בדקה לכל מפתח ועד ${n(business.max_api_requests_per_day)} ביום לכל עסק`);
    const aiRate = latestBody("ai_rate_per_hour").match(/select (\d+)/)?.[1];
    expect(aiRate).toBeDefined();
    expect(text).toContain(`עד ${aiRate} פעולות AI בשעה`);
    const rates = latestBody("message_rate_per_minute");
    const rate = (channel: string) => rates.match(new RegExp(`when '${channel}' then (\\d+)`))?.[1];
    expect(text).toContain(`עד ${rate("email")} אימיילים, ${rate("sms")} הודעות SMS ו-${rate("whatsapp")} הודעות WhatsApp בדקה`);
    // where a number depends on the plan, it points to the plan screen
    expect(text).toContain("הגדרות > חבילה ושימוש");
  });
});
