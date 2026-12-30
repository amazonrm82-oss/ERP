import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { collapsibleDomState, collapsibleExpanded, hashTarget } from "@/components/ui/collapsible-card-logic";
import { LEAD_JUMP_LINKS, LEAD_SECTION_IDS } from "@/features/leads/jump-links";
import { jumpPaddingTop } from "@/features/record-card/sticky";

const page = readFileSync("src/app/o/[orgId]/leads/[leadId]/page.tsx", "utf8");

describe("issue #32: the lead card", () => {
  it("1.1: the side column starts with the details, the status, the tasks and the meetings, then the rest in the old order", () => {
    const order = [
      "<LeadDetailsCard",
      "{isConverted ? (",
      "<RecordTasks",
      "<RecordMeetings",
      "<AiRecordCard",
      "<CompletenessCard",
      "<LeadScoreCard",
      "<LeadReferralsCard",
      "<TagPicker",
      "<RecordSignaturesCard",
      "<LibraryLinksCard",
      "<PrefillLinksCard",
      "<RecordConsents",
    ].map((marker) => page.indexOf(marker));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("1.3: the five approved labels, in order, each pointing at a section the page has", () => {
    expect(LEAD_JUMP_LINKS.map((link) => link.label)).toEqual(["פעילות", "פרטים", "משימות ופגישות", "מסמכים", "עוד"]);
    for (const key of Object.keys(LEAD_SECTION_IDS)) {
      expect(page).toContain(`id={LEAD_SECTION_IDS.${key}}`);
    }
    expect(LEAD_JUMP_LINKS.map((link) => link.href)).toEqual(Object.values(LEAD_SECTION_IDS).map((id) => `#${id}`));
  });

  it("1.2 / 1.7: the contact details (with the lone email link) sit in the sticky part with the name and the actions", () => {
    const sticky = page.slice(page.indexOf("<RecordStickyBar"), page.indexOf("</RecordStickyBar>"));
    for (const marker of ["<h1", "<Badge", "<SendEmailButton", "<FollowButton", "<MoreActions", "<ContactActions"]) {
      expect(sticky).toContain(marker);
    }
  });

  it("1.2: the scroll padding grows by the sticky part's height", () => {
    expect(jumpPaddingTop(0)).toBe("4.5rem");
    expect(jumpPaddingTop(Number.NaN)).toBe("4.5rem");
    expect(jumpPaddingTop(151.2)).toBe("calc(4.5rem + 152px)");
  });
});

describe("issue #32 1.4: collapsed sections", () => {
  it("opens by itself only while the section holds something, until the person chooses", () => {
    expect(collapsibleExpanded("auto", false)).toBe(false);
    expect(collapsibleExpanded("auto", true)).toBe(true);
    expect(collapsibleExpanded("closed", true)).toBe(false);
    expect(collapsibleExpanded("open", false)).toBe(true);
  });

  it("draws content known on the server open, and leaves a streamed card's own mark to the CSS", () => {
    expect(collapsibleDomState("auto", true)).toBe("open");
    expect(collapsibleDomState("auto", false)).toBe("auto");
    expect(collapsibleDomState("closed", true)).toBe("closed");
  });

  it("reads the target of a link", () => {
    expect(hashTarget("")).toBeNull();
    expect(hashTarget("#")).toBeNull();
    expect(hashTarget("#lead-more")).toBe("lead-more");
    expect(hashTarget("#%D7%90")).toBe("א");
    expect(hashTarget("#%E0%A4%A")).toBe("%E0%A4%A");
  });

  it("collapses exactly the owner's seven sections on the lead card, each by its own title", () => {
    const titles = [...page.matchAll(/<CollapsibleCard titleId=\{?["`]([^"`]+)["`]/g)].map((match) => match[1]);
    expect(titles).toEqual([
      "ai-card-title",
      "lead-referrals-title",
      "tags-${lead.id}",
      "signatures-${lead.id}",
      "library-links-${lead.id}",
      "prefill-links-${lead.id}",
      "record-consents-title",
    ]);
  });

  it("the cards that read their own data mark their content, so the section opens with it", () => {
    for (const file of [
      "src/features/signatures/components/record-signatures-card.tsx",
      "src/features/library-links/components/library-links-card.tsx",
      "src/features/prefill-links/components/prefill-links-card.tsx",
      "src/features/consents/components/record-consents.tsx",
    ]) {
      expect(readFileSync(file, "utf8")).toContain("data-has-content=");
    }
  });
});
