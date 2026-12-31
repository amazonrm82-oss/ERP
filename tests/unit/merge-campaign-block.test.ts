import { describe, expect, it } from "vitest";

import fixture from "./fixtures/merge-campaign-block.json";
import {
  btrimSpaces,
  campaignBlockKey,
  campaignBlockLabel,
  campaignBlockText,
  campaignBlockTexts,
  hasVisitData,
  MORE_DETAILS,
} from "../../src/features/merge/campaign-block";
import { firstSourceEmpty } from "../../src/features/merge/first-source-lock";

// CAP-02 / ADS-01 (021997): the merge screen's row for a lead's campaign block
describe("merge: the campaign block row", () => {
  const visit = {
    campaign: "חורף",
    utm: { utm_source: "google", utm_medium: "cpc" },
    referrer_url: "https://www.google.com/",
    landing_url: null,
    gclid: "g-1",
    fbclid: null,
    ctwa_clid: null,
  };

  it("is empty when the lead has none of the block", () => {
    expect(campaignBlockKey({ campaign: " ", utm: {} })).toBeNull();
    expect(campaignBlockText({ campaign: null, utm: {} })).toBeNull();
  });

  it("reads as the lead card's lines, without the Meta lead id", () => {
    const text = campaignBlockText({ ...visit, meta_lead_id: "m-1" });
    expect(text).toContain("קמפיין: חורף");
    expect(text).toContain("מקור הפנייה: google / cpc");
    expect(text).toContain("מזהה פרסום: Google Ads");
    expect(text).not.toContain("Meta");
  });

  it("the key does not depend on the order of utm's keys", () => {
    expect(campaignBlockKey({ ...visit, utm: { utm_medium: "cpc", utm_source: "google" } })).toBe(campaignBlockKey(visit));
  });

  it("a difference the short lines hide still makes the row differ", () => {
    const [keep, dup] = campaignBlockTexts(visit, { ...visit, gclid: "g-2" });
    expect(dup).not.toBe(keep);
    expect(dup).toContain(MORE_DETAILS);
    const [same1, same2] = campaignBlockTexts(visit, { ...visit });
    expect(same1).toBe(same2);
  });
});

describe("merge: the campaign block's normalization (= app.merge_pick_check)", () => {
  it("trims texts and drops an empty utm.extra", () => {
    const a = { campaign: "חורף", gclid: "g", utm: { utm_source: "google", extra: {} } };
    const b = { campaign: " חורף ", gclid: "g ", utm: { utm_source: "google" } };
    expect(campaignBlockKey(a)).toBe(campaignBlockKey(b));
    expect(campaignBlockKey({ utm: { extra: {} }, referrer_url: "  " })).toBeNull();
  });
});

describe("merge: the campaign block row's label (owner 1122)", () => {
  const campaignOnly = { campaign: "חורף", utm: { utm_source: "google" }, gclid: "  ", landing_url: null };
  const withVisit = { campaign: "אביב", utm: {}, landing_url: "https://example.com/spring" };

  it("is \"קמפיין\" when neither lead has visit data", () => {
    expect(campaignBlockLabel(campaignOnly, { campaign: null, utm: { utm_medium: "cpc" } })).toBe("קמפיין");
    expect(hasVisitData(campaignOnly)).toBe(false);
  });

  it("is \"פרטי הקמפיין והביקור\" when both have visit data", () => {
    expect(campaignBlockLabel(withVisit, { ...campaignOnly, fbclid: "f-1" })).toBe("פרטי הקמפיין והביקור");
  });

  it("is \"פרטי הקמפיין והביקור\" when only one of them has visit data", () => {
    expect(campaignBlockLabel(campaignOnly, withVisit)).toBe("פרטי הקמפיין והביקור");
    expect(campaignBlockLabel({ referrer_url: "https://ref/" }, campaignOnly)).toBe("פרטי הקמפיין והביקור");
  });
});

describe("merge: a contact's campaign block (owner 1126 ב)", () => {
  it("reads like a lead's, and a contact (no visit data) is labelled \"קמפיין\"", () => {
    const a = { campaign: "חורף", utm: { utm_source: "google" } };
    expect(campaignBlockText(a)).toContain("קמפיין: חורף");
    expect(campaignBlockLabel(a, { campaign: null, utm: null })).toBe("קמפיין");
    expect(campaignBlockKey({ campaign: null, utm: null })).toBeNull();
  });
});

// CAP-02 / ADS-01 follow-up: the screen's normalization is app.merge_pick_check's, case by case (the same fixture runs
// through the database in tests/db/637-merge-campaign-pick.test.ts)
describe("merge: the campaign block's shared cases (= app.merge_pick_check)", () => {
  const { base, cases } = fixture as {
    base: Record<string, unknown>;
    cases: { name: string; keep: Record<string, unknown>; dup: Record<string, unknown>; same: boolean }[];
  };
  for (const c of cases) {
    it(c.name, () => {
      expect(campaignBlockKey({ ...base, ...c.dup }) === campaignBlockKey({ ...base, ...c.keep })).toBe(c.same);
    });
  }

  it("trims only the space character, as Postgres btrim", () => {
    expect(btrimSpaces("  a b  ")).toBe("a b");
    expect(btrimSpaces("\ta\n")).toBe("\ta\n");
    expect(btrimSpaces("\u00a0a")).toBe("\u00a0a");
    // a value of white space other than spaces is not empty for the database, so not for the screen either
    expect(campaignBlockKey({ campaign: "\t", utm: {} })).not.toBeNull();
    expect(hasVisitData({ gclid: "\n" })).toBe(true);
    expect(firstSourceEmpty({ source_id: null, campaign: "\t", utm: {} })).toBe(false);
    expect(firstSourceEmpty({ source_id: null, campaign: "   ", utm: {} })).toBe(true);
  });
});
