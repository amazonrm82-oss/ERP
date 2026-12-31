import { describe, expect, it } from "vitest";

import { firstSourceEmpty, lockedMergeKeys, mergeChoice } from "../../src/features/merge/first-source-lock";

// SEG-02 / DQL-04 with CAP-02 (021997): the merge rows a non-admin may not take from the duplicate
describe("merge: first source lock on the merge screen", () => {
  const visit = { campaign: "אביב", utm: { utm_source: "facebook" }, fbclid: "f-1" };
  const empty = { campaign: null, utm: {}, source_id: null };

  it("first source empty mirrors app.first_source_empty (utm.extra alone does not count)", () => {
    expect(firstSourceEmpty(empty)).toBe(true);
    expect(firstSourceEmpty({ ...empty, campaign: "  ", utm: { extra: { msclkid: "m" } }, referrer_url: "https://x/" })).toBe(true);
    expect(firstSourceEmpty({ ...empty, source_id: "s" })).toBe(false);
    expect(firstSourceEmpty({ ...empty, utm: { utm_source: "" } })).toBe(false);
  });

  it("a kept lead with its source set: source and the campaign block are locked for a non-admin, free for an admin", () => {
    const keep = { ...empty, source_id: "s" };
    expect(lockedMergeKeys("lead", keep, visit, false)).toEqual(["source_id", "campaign"]);
    expect(lockedMergeKeys("lead", keep, visit, true)).toEqual([]);
    expect(lockedMergeKeys("contact", keep, visit, false)).toEqual(["source_id", "campaign"]);
    expect(lockedMergeKeys("contact", { ...empty, campaign: "x" }, empty, false)).toEqual(["source_id", "campaign"]);
    expect(lockedMergeKeys("contact", { ...empty, utm: { extra: { m: "1" } } }, empty, false)).toEqual(["campaign"]);
    expect(lockedMergeKeys("company", keep, visit, false)).toEqual([]);
  });

  it("an empty first source: nothing locked, unless an empty duplicate block would wipe the kept one", () => {
    expect(lockedMergeKeys("lead", empty, visit, false)).toEqual([]);
    expect(lockedMergeKeys("lead", { ...empty, gclid: "g" }, empty, false)).toEqual(["campaign"]);
    expect(lockedMergeKeys("lead", { ...empty, gclid: "g" }, empty, true)).toEqual([]);
  });

  it("a locked row keeps the kept value read-only, even when it is empty; others default as before", () => {
    expect(mergeChoice("campaign", null, ["campaign"])).toEqual({ choice: "keep", readOnly: true });
    expect(mergeChoice("campaign", null, [])).toEqual({ choice: "merge", readOnly: false });
    expect(mergeChoice("campaign", "x", [])).toEqual({ choice: "keep", readOnly: false });
  });
});

describe("merge: the screen's fields carry the contact block (owner 1126 ב)", () => {
  it("contact campaign row brings utm", async () => {
    const { mergePicks } = await import("../../src/features/merge/fields");
    expect(Object.keys(mergePicks("contact", (k) => k === "campaign")).sort()).toEqual(["campaign", "utm"]);
  });
});
