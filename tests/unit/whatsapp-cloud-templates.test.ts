import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { fillCloudTemplate, freeTextProblem, marketingEnvelopeProblem, templateVariables, variableProblem, windowOpen } from "@/features/whatsapp/cloud/templates";

const envelopeFixture = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "whatsapp-marketing-envelope.json"), "utf8")) as {
  body: string;
  problem: "prefix" | "optout" | null;
}[];
const fixture = JSON.parse(readFileSync(path.join(__dirname, "fixtures", "whatsapp-template-variables.json"), "utf8")) as { body: string; variables: number }[];

describe("WA-04 template rules (= app.whatsapp_template_variables, shared fixture)", () => {
  it.each(fixture)("variables of %j", ({ body, variables }) => {
    expect(templateVariables(body)).toBe(variables);
  });

  it.each(envelopeFixture)("a marketing template's envelope (= app.whatsapp_marketing_envelope_problem): %j", ({ body, problem }) => {
    expect(marketingEnvelopeProblem(body)).toBe(problem);
  });

  it("a value Meta accepts", () => {
    expect(variableProblem("דנה")).toBeNull();
    expect(variableProblem("  ")).toBe("empty");
    expect(variableProblem("שורה\nשנייה")).toBe("line_break");
    expect(variableProblem("א\tב")).toBe("line_break");
    expect(variableProblem("יום    ראשון")).toBe("spaces");
    expect(variableProblem("א".repeat(1001))).toBe("too_long");
  });

  it("fills from the last number down, like the database", () => {
    expect(fillCloudTemplate("שלום {{1}}, {{2}} ו-{{1}}", ["דנה", "מחר"])).toBe("שלום דנה, מחר ו-דנה");
    expect(fillCloudTemplate("{{1}} {{11}}", Array.from({ length: 11 }, (_, i) => `v${i + 1}`))).toBe("v1 v11");
    // RVW-212: one pass, a value is never expanded again
    expect(fillCloudTemplate("{{1}} {{2}}", ["{{2}}", "x"])).toBe("{{2}} x");
    expect(fillCloudTemplate("{{2}} {{1}}", ["a{{1}}", "{{1}}b"])).toBe("{{1}}b a{{1}}");
    expect(fillCloudTemplate("{{3}} {{01}}", ["a"])).toBe("{{3}} {{01}}");
  });

  it("free text and the 24-hour window", () => {
    expect(freeTextProblem(" שלום\nלך ")).toBeNull();
    expect(freeTextProblem("  ")).toBe("empty");
    expect(freeTextProblem("x".repeat(4097))).toBe("too_long");
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect(windowOpen(null, now)).toBe(false);
    expect(windowOpen("2026-12-14T12:30:00Z", now)).toBe(true);
    expect(windowOpen("2026-12-14T11:30:00Z", now)).toBe(false);
  });
});
