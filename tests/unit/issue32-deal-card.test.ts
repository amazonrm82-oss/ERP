import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DEAL_JUMP_LINKS, DEAL_SECTION_IDS } from "@/features/deals/jump-links";
import { LEAD_JUMP_LINKS } from "@/features/leads/jump-links";

const page = readFileSync("src/app/o/[orgId]/deals/[dealId]/page.tsx", "utf8");
const side = page.slice(page.indexOf('<div className="order-1 space-y-5 lg:order-2">'));
const sticky = page.slice(page.indexOf("<RecordStickyBar"), page.indexOf("</RecordStickyBar>"));
const more = sticky.slice(sticky.indexOf("<MoreActions"), sticky.indexOf("</MoreActions>"));

describe("issue #32: the deal card", () => {
  it("1.1: the side column starts with the details, the stage, the tasks and the meetings, then the rest in the old order", () => {
    const order = [
      "<DealDetailsCard",
      'aria-labelledby="deal-stage-title"',
      "<RecordTasks",
      "<RecordMeetings",
      "<AiRecordCard",
      "<DealChecklistSection",
      "<DealScriptsSection",
      "<ForecastCategorySection",
      "<CompletenessCard",
      "<DealContactsCard",
      "<DealContinuationCard",
      "<TagPicker",
    ].map((marker) => side.indexOf(marker));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("1.3: the lead card's five approved labels, in order, each pointing at a section the page has", () => {
    expect(DEAL_JUMP_LINKS.map((link) => link.label)).toEqual(LEAD_JUMP_LINKS.map((link) => link.label));
    for (const key of Object.keys(DEAL_SECTION_IDS)) {
      expect(page).toContain(`id={DEAL_SECTION_IDS.${key}}`);
    }
    expect(DEAL_JUMP_LINKS.map((link) => link.href)).toEqual(Object.values(DEAL_SECTION_IDS).map((id) => `#${id}`));
    expect(sticky).toContain("links={DEAL_JUMP_LINKS}");
  });

  it("1.2: the name, the status badge, the actions and the WhatsApp button to the deal's contact sit in the sticky part", () => {
    for (const marker of ["<h1", "<Badge", "<SendEmailButton", "<FollowButton", "<MoreActions", "<WhatsappButton"]) {
      expect(sticky).toContain(marker);
    }
    expect(page).not.toContain("<PageHeader");
  });

  it("1.6: one main action (email), one secondary (follow), every other action of the card in \"עוד פעולות\"", () => {
    expect(sticky.slice(sticky.indexOf("<SendEmailButton"), sticky.indexOf("/>", sticky.indexOf("<SendEmailButton")))).toContain("primary");
    expect(sticky.indexOf("<FollowButton")).toBeLessThan(sticky.indexOf("<MoreActions"));
    for (const marker of ["<SendSmsButton", "<SendWhatsAppButton", "<ShareButton", "<ManualAutomationsButton", "<BillingFromDealButton", "החיוב החוזר", "<ShareSummary", "<PrintButton"]) {
      expect(more).toContain(marker);
      // each action is on the page once: moved, never copied
      expect(page.split(marker).length - 1).toBe(1);
    }
  });

  it("1.4: collapses exactly the owner's eight deal sections, each by its own title", () => {
    const titles = [...page.matchAll(/<CollapsibleCard titleId=\{?["`]([^"`]+)["`]/g)].map((match) => match[1]);
    expect(titles.sort()).toEqual(
      [
        "signatures-${deal.id}",
        "library-links-${deal.id}",
        "splits-${deal.id}",
        "ai-card-title",
        "deal-scripts-title",
        "deal-forecast-title",
        "deal-continuation-title",
        "tags-${deal.id}",
      ].sort(),
    );
    // the AI assistant always starts collapsed (owner): no content flag
    expect(page).toContain('<CollapsibleCard titleId="ai-card-title">');
  });

  it("1.4: the cards' own title ids match the sections that wrap them, and the commission card marks its content", () => {
    expect(readFileSync("src/features/commissions/components/splits-card.tsx", "utf8")).toContain("data-has-content=");
    expect(readFileSync("src/features/call-scripts/components/deal-scripts-section.tsx", "utf8")).toContain('id="deal-scripts-title"');
    expect(readFileSync("src/features/forecast-categories/components/forecast-category-section.tsx", "utf8")).toContain('id="deal-forecast-title"');
    expect(readFileSync("src/features/deals/components/deal-continuation-card.tsx", "utf8")).toContain('id="deal-continuation-title"');
  });
});
