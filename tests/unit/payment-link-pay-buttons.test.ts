import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PayButton } from "@/features/payment-links/components/pay-button";
import { PAY_LINK_PLACEHOLDER, paymentLinkLogText, paymentLinkMessage, sendablePayUrl } from "@/features/payment-links/share";
import { StatementView } from "@/features/statements/components/statement-view";
import { publicStatementFrom } from "@/features/statements/public";
import { latestMigrationText } from "./helpers/migrations";

// LNK-06 (owner (417) א): the staff card's WhatsApp text and the customer pages' "לתשלום" button.

const URL_A = "https://pay.example.com/p/abc";

const STATEMENT = {
  business: { name: "נגריית הצפון", legal_name: null, tax_id: null, address_line: null, city: null, postal_code: null, phone: null, email: null },
  brand: { logo: null, color: null },
  customer: { name: "דנה" },
  today: "2026-11-01",
  currency: "ILS",
  documents: [
    { type: "tax_invoice", number: "1001", doc_date: "2026-09-01", due_date: "2026-10-01", amount_agorot: 10000, balance_agorot: 6000, overdue_days: 31 },
    { type: "tax_invoice", number: "1002", doc_date: "2026-09-02", due_date: null, amount_agorot: 5000, balance_agorot: 5000, overdue_days: 0 },
  ],
  more: 0,
  payments: [],
  payments_more: 0,
  bank: null,
  totals: { open_agorot: 11000, overdue_agorot: 6000, credit_agorot: 0 },
  built_with: false,
};

describe("payment link sharing (LNK-06)", () => {
  it("offers only an https page", () => {
    expect(sendablePayUrl(URL_A)).toBe(URL_A);
    expect(sendablePayUrl("http://pay.example.com/p")).toBeNull();
    expect(sendablePayUrl("javascript:alert(1)")).toBeNull();
    expect(sendablePayUrl("https://pay.example.com/a b")).toBeNull();
    expect(sendablePayUrl(null)).toBeNull();
  });

  it("writes the WhatsApp message, and logs it without the address", () => {
    const message = paymentLinkMessage(URL_A, "₪100.00", "נגריית הצפון", "דנה");
    expect(message).toBe(`שלום דנה, כאן נגריית הצפון. לתשלום של ₪100.00 אפשר להיכנס לקישור הזה: ${URL_A}`);
    expect(paymentLinkMessage(URL_A, "₪100.00", null, null)).toBe(`שלום, לתשלום של ₪100.00 אפשר להיכנס לקישור הזה: ${URL_A}`);
    const logged = paymentLinkLogText(URL_A, "₪100.00", "נגריית הצפון", "דנה");
    expect(logged).not.toContain(URL_A);
    expect(logged).toContain(PAY_LINK_PLACEHOLDER);
  });
});

describe("the customer pages' pay button (LNK-06)", () => {
  it("opens the provider's page in a new tab without an opener or referrer", () => {
    const html = renderToStaticMarkup(createElement(PayButton, { url: URL_A }));
    expect(html).toContain(`href="${URL_A}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("לתשלום");
  });

  it("puts the button on the statement row of the document with a link, and nowhere else", () => {
    const page = publicStatementFrom({ ...STATEMENT, pay_links: [{ type: "tax_invoice", number: "1002", url: URL_A }] })!;
    expect(page.lines.map((l) => l.payUrl)).toEqual([null, URL_A]);
    const html = renderToStaticMarkup(createElement(StatementView, { data: page, logoUrl: null }));
    // one button on the phone card and one in the table, both of 1002
    expect(html.split(`href="${URL_A}"`).length - 1).toBe(2);
    // a page address that is not https never becomes a button
    const http = publicStatementFrom({ ...STATEMENT, pay_links: [{ type: "tax_invoice", number: "1002", url: "http://pay.example.com/x" }] })!;
    expect(http.lines.every((l) => l.payUrl === null)).toBe(true);
  });

  it("shows no pay column without links (the staff view, an older answer)", () => {
    const page = publicStatementFrom(STATEMENT)!;
    expect(page.lines.every((l) => !l.payUrl)).toBe(true);
    const html = renderToStaticMarkup(createElement(StatementView, { data: page, logoUrl: null }));
    expect(html).not.toContain("חברת הסליקה");
  });

  it("is answered by the three public functions of the latest migration", () => {
    const latest = (fn: string) => latestMigrationText((sql) => sql.toLowerCase().includes(`create or replace function public.${fn}(`)) ?? "";
    expect(latest("quote_public")).toContain("'pay_url', app.payment_link_pay_url(v_quote.organization_id, v_quote.id, null, null)");
    expect(latest("order_public")).toContain("'pay_url', app.payment_link_pay_url(v_order.organization_id, null, v_order.id, null)");
    expect(latest("statement_public")).toContain("'pay_links'");
  });
});
