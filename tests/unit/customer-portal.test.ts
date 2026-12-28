import { describe, expect, it } from "vitest";

import { PORTAL_ITEM_PATH, portalEmpty, publicPortalFrom } from "@/features/customer-portal/public";

const answer = (over: Record<string, unknown> = {}) => ({
  business: { name: "עסק" },
  brand: { logo: null, color: null },
  customer: { name: "דנה" },
  currency: "ILS",
  quotes: { items: [{ number: "Q-1", title: "הצעה", total_agorot: 11700, valid_until: "2026-12-31", ref: "a".repeat(32) }], more: 0 },
  documents: { items: [], more: 0 },
  payment_links: { items: [{ title: "תשלום", amount_agorot: 5000, expires_on: "2026-12-30", url: "https://pay.example.test/x" }], more: 0 },
  built_with: true,
  ...over,
});

describe("PTL-02..PTL-04: the customer portal's answer", () => {
  it("reads quotes, documents and payment links; documents for signature are not a section (they wait for the owner)", () => {
    const p = publicPortalFrom(answer());
    expect(p?.quotes?.items).toHaveLength(1);
    expect(p?.payments?.items[0].url).toBe("https://pay.example.test/x");
    expect(p && Object.keys(p)).not.toContain("signatures");
  });

  it("opens only a quote, a document or an order page, never a signing page or anything else", () => {
    expect(PORTAL_ITEM_PATH.test(`/f/quote/${"a".repeat(64)}`)).toBe(true);
    expect(PORTAL_ITEM_PATH.test(`/f/order/${"a".repeat(64)}`)).toBe(true);
    expect(PORTAL_ITEM_PATH.test(`/f/doc/${"a".repeat(64)}`)).toBe(true);
    expect(PORTAL_ITEM_PATH.test(`/f/sign/${"a".repeat(64)}`)).toBe(false);
    expect(PORTAL_ITEM_PATH.test("https://evil.example/f/quote/x")).toBe(false);
  });

  it("drops a payment page that is not https, and refuses a malformed answer", () => {
    const p = publicPortalFrom(answer({ payment_links: { items: [{ title: null, amount_agorot: 1, expires_on: null, url: "http://x.test" }], more: 0 } }));
    expect(p?.payments?.items).toEqual([]);
    expect(publicPortalFrom({ ...answer(), quotes: { items: [{ ref: "zz" }], more: 0 } })).toBeNull();
    expect(publicPortalFrom(null)).toBeNull();
  });

  it("is empty when no section has an item", () => {
    const p = publicPortalFrom(answer({ quotes: null, payment_links: { items: [], more: 0 } }));
    expect(p && portalEmpty(p)).toBe(true);
  });

  it("owner (955) ב: reads accepted quotes and orders read-only; an order without a ref is not opened; absent keys are null", () => {
    const p = publicPortalFrom(
      answer({
        quotes: null,
        payment_links: { items: [], more: 0 },
        accepted_quotes: { items: [{ number: "Q-2", title: "אושרה", total_agorot: 500, accepted_on: "2026-12-20", ref: "b".repeat(32) }], more: 0 },
        orders: {
          items: [
            { number: "O-1", status: "delivered", total_agorot: 900, order_date: "2026-12-21", ref: "c".repeat(32) },
            { number: "O-2", status: "new", total_agorot: 100, order_date: "2026-12-22" },
          ],
          more: 0,
        },
      }),
    );
    expect(p?.acceptedQuotes?.items[0].acceptedOn).toBe("2026-12-20");
    expect(p?.orders?.items.map((o) => [o.statusLabel, o.ref])).toEqual([
      ["סופקה", "c".repeat(32)],
      ["חדשה", null],
    ]);
    expect(p && portalEmpty(p)).toBe(false);
    // an older database answers neither key
    const old = publicPortalFrom(answer());
    expect(old?.acceptedQuotes).toBeNull();
    expect(old?.orders).toBeNull();
  });

  it("owner (1012) ב: reads the customer's projects read-only, with the status page's fields only; an older database answers null", () => {
    const project = {
      name: "שיפוץ",
      stage: "בעבודה",
      stage_done: false,
      tasks_total: 4,
      tasks_done: 1,
      start_date: "2026-12-01",
      due_date: null,
      completed_on: null,
      note: "מתחילים ריצוף",
      note_on: "2026-12-27",
    };
    const p = publicPortalFrom(answer({ quotes: null, payment_links: { items: [], more: 0 }, projects: { items: [project], more: 0 } }));
    expect(p?.projects?.items[0]).toEqual({
      name: "שיפוץ",
      stage: "בעבודה",
      stageDone: false,
      tasksTotal: 4,
      tasksDone: 1,
      startDate: "2026-12-01",
      dueDate: null,
      completedOn: null,
      note: "מתחילים ריצוף",
      noteOn: "2026-12-27",
    });
    expect(p && portalEmpty(p)).toBe(false);
    expect(publicPortalFrom(answer())?.projects).toBeNull();
    expect(publicPortalFrom(answer({ projects: { items: [{ ...project, tasks_total: -1 }], more: 0 } }))).toBeNull();
  });

  it("owner (1027) א: reads the balance and the tickets read-only; an older database answers null; a balance alone is not empty", () => {
    const p = publicPortalFrom(
      answer({
        quotes: null,
        payment_links: { items: [], more: 0 },
        balance: { open_agorot: 11500, overdue_agorot: 7500, credit_agorot: 0 },
        tickets: {
          items: [
            { subject: "תקלה", status: "waiting", opened_on: "2026-12-01", closed_on: null, replies_count: 2, replies: [{ on: "2026-12-03", channel: "phone" }, { on: "2026-12-02", channel: "nope" }] },
          ],
          more: 0,
        },
      }),
    );
    expect(p?.balance).toEqual({ openAgorot: 11500, overdueAgorot: 7500, creditAgorot: 0 });
    expect(p?.tickets?.items[0]).toEqual({
      subject: "תקלה",
      statusLabel: "ממתינה ללקוח",
      openedOn: "2026-12-01",
      closedOn: null,
      repliesCount: 2,
      replies: [
        { on: "2026-12-03", channelLabel: "טלפון" },
        { on: "2026-12-02", channelLabel: "אחר" },
      ],
    });
    expect(p && portalEmpty(p)).toBe(false);
    const balanceOnly = publicPortalFrom(answer({ quotes: null, payment_links: { items: [], more: 0 }, balance: { open_agorot: 100, overdue_agorot: 0, credit_agorot: 0 } }));
    expect(balanceOnly && portalEmpty(balanceOnly)).toBe(false);
    const zero = publicPortalFrom(answer({ quotes: null, payment_links: { items: [], more: 0 }, balance: { open_agorot: 0, overdue_agorot: 0, credit_agorot: 0 } }));
    expect(zero && portalEmpty(zero)).toBe(true);
    const old = publicPortalFrom(answer());
    expect(old?.tickets).toBeNull();
    expect(old?.balance).toBeNull();
  });
});
