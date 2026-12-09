import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));

import { PublicPageFooter } from "@/features/branding/components/public-page";
import { Booked, PublicBookingForm } from "@/features/booking/components/public-booking-form";
import { BookingManageCancel, BookingManageChange, BookingManageConfirm } from "@/features/booking/components/booking-manage-actions";
import { confirmationFrom } from "@/features/booking/public";
import { DocumentView } from "@/features/document-links/components/document-view";
import { publicDocumentFrom } from "@/features/document-links/public";
import { OrderDocument } from "@/features/orders/components/order-document";
import { publicOrderFrom } from "@/features/orders/public";
import { PayButton } from "@/features/payment-links/components/pay-button";
import { PrintButton } from "@/features/print/components/print-button";
import { QuoteAnswerArea } from "@/features/quotes/components/quote-answer-area";
import { QuoteDecisionPanel } from "@/features/quotes/components/quote-decision-panel";
import { QuoteDocument } from "@/features/quotes/components/quote-document";
import { QuoteQuestionForm } from "@/features/quotes/components/quote-question-form";
import { ScheduleSection } from "@/features/quotes/components/schedule-section";
import { publicQuoteFrom } from "@/features/quotes/public";
import { SignPanel } from "@/features/signatures/components/sign-panel";
import { StatementView } from "@/features/statements/components/statement-view";
import { publicStatementFrom } from "@/features/statements/public";

// HEB-07 part one: every customer-page component, rendered in Hebrew, must stay byte for byte what it was before the
// customer's language came in (the fixtures were written from the components as they stood at commit dc25055, before any
// of them took a `locale`). Run with UPDATE_HE_FIXTURES=1 only to record them again from a commit known to be right.

const DIR = path.resolve(__dirname, "fixtures/customer-locale-he");
const UPDATE = process.env.UPDATE_HE_FIXTURES === "1";

const quoteAnswer = {
  quote: {
    number: "QT-1042", title: "שיפוץ מטבח", status: "sent", quote_date: "2026-10-16", valid_until: "2026-11-15", sent_at: "2026-10-16T09:00:00+00:00",
    prices_include_vat: false, no_vat_reason: null, no_vat_note: null, discount_bp: 500, discount_agorot: null, notes: "תודה", terms: "שוטף + 30",
    vat_rate_bp: 1800, subtotal_agorot: 30000, discount_total_agorot: 1000, net_total_agorot: 29000, vat_agorot: 5220, total_agorot: 34220,
  },
  customer: { name: "לקוח בע\"מ", contact: "דנה" },
  lines: [
    { position: 1, kind: "group", name: "שלב א", description: null, unit_name: null, quantity: 1, unit_price_agorot: 0, discount_bp: null, discount_agorot: null, vat_exempt: false, billing: "one_time", is_optional: false, optional_selected: false, total_agorot: 0 },
    { position: 2, kind: "item", name: "עבודה", description: "תיאור", unit_name: "שעה", quantity: "2", unit_price_agorot: 10000, discount_bp: 1000, discount_agorot: null, vat_exempt: false, billing: "monthly", is_optional: false, optional_selected: false, total_agorot: 18000, recipient: "נועה" },
    { position: 3, kind: "item", name: "תוספת", description: null, unit_name: null, quantity: 1, unit_price_agorot: 12000, discount_bp: null, discount_agorot: null, vat_exempt: false, billing: "one_time", is_optional: true, optional_selected: false, total_agorot: 12000 },
  ],
  business: { name: "העסק הרשום", tax_id: "515555555", address_line: "הרצל 1", city: "תל אביב", postal_code: null, phone: "03-5555555", email: "a@b.co" },
  design: { header_text: "שלום", footer_text: "פרטי חשבון", show_logo: true, show_business_details: true, accent_color: null },
  brand: { logo: null, color: "#1e56d6" },
  built_with: true,
  schedule: [{ name: "מקדמה", percent_bp: 3000, due_date: "2026-11-01", milestone: "בחתימה", amount_agorot: 10266 }],
};

const orderAnswer = {
  order: {
    number: "ORD-1001", status: "new", order_date: "2026-10-20", delivery_date: "2026-10-27", shipping_address: "רחוב 1", notes: "הערה",
    prices_include_vat: true, no_vat_reason: null, no_vat_note: null, discount_bp: null, discount_agorot: null, vat_rate_bp: 1800,
    subtotal_agorot: 20000, discount_total_agorot: 0, net_total_agorot: 20000, vat_agorot: 3600, total_agorot: 23600,
  },
  customer: { name: "דנה" },
  lines: [{ position: 0, kind: "item", name: "עבודה", description: null, unit_name: null, quantity: 2, unit_price_agorot: 10000, discount_bp: null, discount_agorot: 500, vat_exempt: false, billing: "yearly", total_agorot: 20000 }],
  schedule: [{ name: "מקדמה", percent_bp: 10000, due_date: null, milestone: "באישור", amount_agorot: 23600 }],
  business: { name: "העסק", tax_id: "1", address_line: "הרצל 1", city: "חיפה", postal_code: null, phone: "04", email: null },
  design: { header_text: null, footer_text: "סוף", show_logo: true, show_business_details: true, accent_color: null },
  brand: { logo: null, color: null },
  built_with: true,
  decision: null,
  fingerprint: "a".repeat(64),
};

const documentAnswer = {
  business: { name: "נגריית הצפון בע\"מ", display_name: "נגריית הצפון" },
  brand: { logo: null, color: "#336699" },
  today: "2026-11-18",
  currency: "ILS",
  document: {
    type: "tax_invoice", number: "1001", doc_date: "2026-11-01", due_date: "2026-11-15", amount_agorot: 11700, net_agorot: 10000, vat_agorot: 1700,
    vat_rate_bp: 1700, allocation_number: "123456789", pay_state: "partial", balance_agorot: 7700, overdue_days: 3,
  },
  lines: [
    { description: "שירות", quantity: 1.5, unit_price_agorot: 10000, discount_agorot: 500, vat_exempt: false, total_agorot: 15000 },
    { description: "פטור", quantity: 1, unit_price_agorot: 100, discount_agorot: 0, vat_exempt: true, total_agorot: 100 },
  ],
  file: true,
  built_with: true,
};

const statementAnswer = {
  business: { name: "נגריית הצפון", legal_name: "נגריית הצפון בע\"מ", tax_id: "515555555", address_line: "הגפן 3", city: "חיפה", postal_code: null, phone: "04-1234567", email: "x@y.co" },
  brand: { logo: null, color: "#225588" },
  customer: { name: "דנה כהן" },
  today: "2026-11-01",
  currency: "ILS",
  documents: [
    { type: "tax_invoice", number: "1001", doc_date: "2026-09-01", due_date: "2026-10-01", amount_agorot: 10000, balance_agorot: 6000, overdue_days: 31 },
    { type: "proforma", number: "7", doc_date: "2026-09-01", due_date: "2026-10-01", amount_agorot: 1000, balance_agorot: 1000, overdue_days: 1, imported: true },
    { type: "opening_balance", number: null, doc_date: "2026-01-01", due_date: null, amount_agorot: 4000, balance_agorot: 4000, overdue_days: 0 },
  ],
  more: 2,
  payments: [
    { paid_on: "2026-10-20", method: "cheque", amount_agorot: 3000 },
    { paid_on: "2026-06-02", method: "transfer", amount_agorot: 1000 },
  ],
  payments_more: 1,
  bank: { bank_name: "בנק הפועלים", bank_branch: "123", bank_account: "12345678", bank_account_name: "נגריה" },
  totals: { open_agorot: 10000, overdue_agorot: 6000, credit_agorot: 500 },
  built_with: true,
};

const booked = confirmationFrom({
  status: "booked",
  starts_at: "2026-10-20T07:00:00+00:00",
  ends_at: "2026-10-20T07:45:00+00:00",
  time_zone: "Asia/Jerusalem",
  meeting: { name: "ייעוץ", format: "phone", location: "זום" },
  rep: "רון",
  manage_token: "a".repeat(64),
})!;

const quote = publicQuoteFrom(quoteAnswer)!;
const order = publicOrderFrom(orderAnswer)!;
const doc = publicDocumentFrom(documentAnswer)!;
const statement = publicStatementFrom(statementAnswer)!;

// one entry per fixture: a component and its props (every one also gets locale "he", which a component that does not take
// it yet ignores)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CASES: Record<string, [ComponentType<any>, Record<string, unknown>]> = {
  "quote-document": [QuoteDocument, { data: { ...quote, logoUrl: null } }],
  "order-document": [OrderDocument, { data: { ...order, logoUrl: null } }],
  "document-view": [DocumentView, { doc }],
  "statement-view": [StatementView, { data: statement, logoUrl: null }],
  schedule: [ScheduleSection, { rows: quote.schedule, id: "s" }],
  "pay-button": [PayButton, { url: "https://pay.example/x", what: "הצעה" }],
  "print-button": [PrintButton, { label: "הדפסה או שמירה כ-PDF" }],
  footer: [PublicPageFooter, { builtWith: true }],
  "decision-quote": [QuoteDecisionPanel, { token: "t", fingerprint: "f" }],
  "decision-order": [QuoteDecisionPanel, { token: "t", fingerprint: "f", subject: "order" }],
  "answer-area": [QuoteAnswerArea, { token: "t", fingerprint: "f", quote: quote.quote, lines: quote.lines }],
  question: [QuoteQuestionForm, { token: "t" }],
  sign: [
    SignPanel,
    {
      token: "t",
      fingerprint: "f",
      fields: [
        { key: "a", kind: "text", label: "כתובת", required: true },
        { key: "b", kind: "checkbox", label: "מסכים", required: true },
        { key: "c", kind: "choice", label: "בחירה", required: false, options: ["א", "ב"] },
        { key: "d", kind: "id_number", label: "ת.ז.", required: false },
      ],
    },
  ],
  "booking-form": [PublicBookingForm, { token: "t", business: "עסק", startsAt: "2026-10-20T07:00:00Z", timeZone: "Asia/Jerusalem", questions: [{ id: "q1", label: "למה?", required: false }], backHref: "/b" }],
  booked: [Booked, { confirmation: { ...booked, manageToken: null }, business: "עסק", startsAt: booked.startsAt, timeZone: "Asia/Jerusalem" }],
  "manage-confirm": [BookingManageConfirm, { token: "t" }],
  "manage-cancel": [BookingManageCancel, { token: "t" }],
  "manage-change": [BookingManageChange, { token: "t", startsAt: "2026-10-20T07:00:00Z", timeZone: "Asia/Jerusalem", business: "עסק", backHref: "/b" }],
};

describe("customer pages in Hebrew are unchanged (HEB-07)", () => {
  for (const [name, [component, props]] of Object.entries(CASES)) {
    it(name, () => {
      const html = renderToStaticMarkup(createElement(component, { ...props, locale: "he" }));
      const file = path.join(DIR, `${name}.html`);
      if (UPDATE || !existsSync(file)) {
        if (!UPDATE) throw new Error(`missing fixture ${name}`);
        mkdirSync(DIR, { recursive: true });
        writeFileSync(file, html);
      }
      expect(html).toBe(readFileSync(file, "utf8"));
      // and without the prop at all: the staff screens never pass it
      expect(renderToStaticMarkup(createElement(component, props))).toBe(html);
    });
  }
});

describe("the same components in English (HEB-07)", () => {
  const en = (name: string) => {
    const [component, props] = CASES[name];
    return renderToStaticMarkup(createElement(component, { ...props, locale: "en" }));
  };

  it("every component renders in English", () => {
    for (const name of Object.keys(CASES)) expect(en(name), name).not.toBe("");
  });

  it("what the business typed reads in its own direction on an English page only", () => {
    expect(en("quote-document")).toContain('dir="auto"');
    expect(en("order-document")).toContain('dir="auto"');
    expect(readFileSync(path.join(DIR, "quote-document.html"), "utf8")).not.toContain('dir="auto"');
  });

  it("the personal link of a booking made on the English page stays English", () => {
    const props = { confirmation: booked, business: "עסק", startsAt: booked.startsAt, timeZone: "Asia/Jerusalem" };
    expect(renderToStaticMarkup(createElement(Booked, { ...props, locale: "en" }))).toContain(`/f/book/manage/${"a".repeat(64)}?lang=en`);
    expect(renderToStaticMarkup(createElement(Booked, { ...props, locale: "he" }))).not.toContain("?lang=");
  });
});
