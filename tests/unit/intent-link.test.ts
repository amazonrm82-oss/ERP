import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { intentPrefetch } from "@/components/ui/intent-link-logic";

// Prefetch on intent (production measurement, December 2026): Next prefetches every <Link> that scrolls into view, and
// for a record page that runs its generateMetadata (auth getUser, org_context, a record read). Lists of 25-50 rows made
// about ten times more server calls than real page views. Links repeated in rows, cards and boards use IntentLink.

describe("intentPrefetch", () => {
  it("does not prefetch before intent, then uses Next's default", () => {
    expect(intentPrefetch(undefined, false)).toBe(false);
    expect(intentPrefetch(null, false)).toBe(false);
    expect(intentPrefetch(undefined, true)).toBe(null);
    expect(intentPrefetch(null, true)).toBe(null);
  });

  it("keeps the caller's explicit choice", () => {
    expect(intentPrefetch(false, true)).toBe(false);
    expect(intentPrefetch(true, false)).toBe(true);
    expect(intentPrefetch("auto", false)).toBe("auto");
  });
});

describe("IntentLink component", () => {
  const source = readFileSync("src/components/ui/intent-link.tsx", "utf8");

  it("is a client component that passes every prop through and still calls the caller's handlers", () => {
    expect(source.startsWith('"use client";')).toBe(true);
    expect(source).toContain("{...props}");
    for (const handler of ["onMouseEnter", "onTouchStart", "onFocus"]) {
      expect(source).toContain(`${handler}?.(event)`);
    }
  });
});

/**
 * Guard: the row, card and board components below render record links through IntentLink. Each file may keep at most
 * the number of plain next/link `<Link` tags listed here (single links: filter tabs, "show more", settings links). A new
 * plain `<Link` in one of them fails this test: use IntentLink when it sits in a repeated row, or raise the number when it
 * is a single link. Separately, no plain `<Link` in these files may point at a record page builder.
 */
const PLAIN_LINKS_ALLOWED: Record<string, number> = {
  "src/components/record-cards.tsx": 0,
  "src/components/ui/table.tsx": 0,
  "src/features/leads/components/leads-table.tsx": 0,
  "src/features/leads/components/leads-board.tsx": 0,
  "src/features/contacts/components/contacts-table.tsx": 0,
  "src/features/companies/components/companies-table.tsx": 0,
  "src/features/deals/components/deals-table.tsx": 0,
  "src/features/deals/components/deals-board.tsx": 2,
  "src/features/deals/components/deal-card-fields.tsx": 0,
  "src/features/tasks/components/tasks-table.tsx": 0,
  "src/features/tasks/components/task-row.tsx": 0,
  "src/app/o/[orgId]/inbox/page.tsx": 0,
  "src/app/o/[orgId]/leads/waiting/page.tsx": 3,
  "src/app/o/[orgId]/page.tsx": 3,
  "src/features/notifications/components/notification-bell.tsx": 1,
  "src/features/calendar/components/calendar-board.tsx": 0,
  "src/features/home/components/next-actions-card.tsx": 0,
  "src/features/home/components/team-tasks-list.tsx": 0,
  "src/features/reports/components/forecast-overdue.tsx": 0,
  "src/features/reports/components/report-body.tsx": 0,
  // MNY-01: the fourth is the dormant group's link to the dormant list (not a record page)
  "src/features/money-waiting/components/money-view.tsx": 4,
  "src/features/pipeline-cleanup/components/cleanup-list.tsx": 0,
  "src/features/documents/components/documents-table.tsx": 0,
  "src/features/payments/components/payments-table.tsx": 0,
  "src/features/quotes/components/quotes-table.tsx": 0,
  "src/features/orders/components/order-list-items.tsx": 0,
  "src/features/products/components/products-table.tsx": 0,
  "src/app/o/[orgId]/payments/collection/page.tsx": 3,
  "src/app/o/[orgId]/reports/goals/deals/page.tsx": 0,
  "src/app/o/[orgId]/reports/to-complete/page.tsx": 1,
  "src/app/o/[orgId]/segments/[segmentId]/page.tsx": 0,
};

const RECORD_HREF = /^\s*(paths\.(lead|contact|company|deal|task)\(|recordPage\(|recordHref\(|quotePath\(|orderPath\(|productPath\(|relatedHref\(|row\._href|task\.related\.href|item\.related\.href)/;

describe("record links in lists use IntentLink", () => {
  for (const [file, allowed] of Object.entries(PLAIN_LINKS_ALLOWED)) {
    it(file, () => {
      const text = readFileSync(file, "utf8");
      expect(text).toContain("<IntentLink");
      const plain = [...text.matchAll(/<Link\b/g)];
      expect(plain.length, "plain <Link tags").toBeLessThanOrEqual(allowed);
      for (const match of plain) {
        const tag = text.slice(match.index, match.index + 400);
        const href = /href=\{([^}]*)\}/.exec(tag)?.[1] ?? "";
        expect(RECORD_HREF.test(href), `plain <Link to a record page: ${href}`).toBe(false);
      }
    });
  }
});
