import { describe, expect, it } from "vitest";

import { INDUSTRY_KITS } from "@/features/industry-templates/kits";
import { industryPage, industryPageTexts, INDUSTRY_PAGE_KEYS } from "@/features/landing/industries";
import { kitsReadFailureLine, publicKitOf, publicKitsOrThrow } from "@/features/landing/industry-kits-public";

// ADM-06 (618) ב: the industry pages built from the published kits' public fields equal the pages built from the kits.
describe("industry pages from the published kits (ADM-06)", () => {
  const answer = { kits: INDUSTRY_KITS.map(publicKitOf) };

  it("a page from the public answer is the page from the kit", () => {
    const kits = publicKitsOrThrow(JSON.parse(JSON.stringify(answer)));
    for (const key of INDUSTRY_PAGE_KEYS) {
      expect(kits[key], key).toBeDefined();
      expect(industryPage(key, kits[key]), key).toEqual(industryPage(key));
      expect(industryPageTexts(industryPage(key, kits[key]))).toEqual(industryPageTexts(industryPage(key)));
    }
  });

  it("the public answer holds no price and no message body", () => {
    const json = JSON.stringify(answer);
    for (const word of ["price", "body", "subject", "intro", "probability", "buffer", "options", "trigger", "actions"]) {
      expect(json, word).not.toContain(`"${word}`);
    }
  });

  it("a refusal or another shape is a failed read; an entry the pages cannot read is left out", () => {
    expect(() => publicKitsOrThrow({ refused: "rate" })).toThrow();
    expect(() => publicKitsOrThrow(null)).toThrow();
    const dropped: string[] = [];
    expect(publicKitsOrThrow({ kits: [{ key: "clinic" }, { key: "Bad Key!", title: "x" }, 7] }, (key) => dropped.push(key))).toEqual({});
    expect(dropped).toEqual(["clinic", "unknown", "unknown"]);
    expect(kitsReadFailureLine(new Error("x https://secret"))).not.toContain("/");
  });

  it("no kit read: the code's page", () => {
    expect(industryPage("clinic", null)).toEqual(industryPage("clinic"));
  });
});
