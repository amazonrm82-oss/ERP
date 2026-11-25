import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BILLING_NOTICE_KINDS, BILLING_NOTICE_WORDING, billingAmountText, buildBillingNoticeEmail } from "@/features/billing-notices/email";
import { createBillingNoticeHandler, parseBillingNoticeComposed } from "@/features/billing-notices/send-handler";
import type { OutgoingMessage } from "@/features/messaging/providers/types";
import { SUPPORT_PHONE } from "@/lib/support-phone";

// BIL-09 (owner (511) א): the email to a business's owners when a charge of Mexuz's billing fails, and its handler.

const org = "11111111-2222-4333-8444-555555555555";
const user = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const plan = `https://mexuzsystem.com/o/${org}/settings/plan`;

describe("the fixed texts (billing-notice-draft-1)", () => {
  const base = { firstName: "דנה", businessName: "סטודיו דנה", amountAgorot: 11800, day: "2026-11-25", planLink: plan };

  it("each kind says what happened, the amount, the day and the plan screen; service footer, no card detail", () => {
    expect(BILLING_NOTICE_WORDING).toBe("billing-notice-draft-1");
    for (const kind of BILLING_NOTICE_KINDS) {
      const mail = buildBillingNoticeEmail({ ...base, kind })!;
      expect(mail.text.split("\n")[0]).toBe("שלום דנה,");
      expect(mail.text).toContain("₪ 118.00");
      expect(mail.text).toContain("25 בנובמבר 2026");
      expect(mail.text).toContain(plan);
      expect(mail.text).toContain(SUPPORT_PHONE);
      expect(mail.text).toContain("זו הודעת שירות על החשבון, לא פרסומת.");
      expect(mail.links).toEqual([plan]);
    }
    expect(buildBillingNoticeEmail({ ...base, kind: "renewal_final" })!.subject).toBe("החיוב לא עבר, וסטודיו דנה עבר למצב קריאה בלבד");
    expect(buildBillingNoticeEmail({ ...base, kind: "renewal_final" })!.text).toContain("בתוך 30 יום");
    expect(buildBillingNoticeEmail({ ...base, kind: "renewal_failed" })!.text).toContain("ננסה לחייב שוב מחר");
    // neutral for a monthly and an annual subscription alike
    for (const kind of BILLING_NOTICE_KINDS) expect(buildBillingNoticeEmail({ ...base, kind })!.text).not.toContain("החודשי");
    expect(buildBillingNoticeEmail({ ...base, kind: "charge_failed" })!.text).toContain("לא חויבתם");
  });

  it("writes the amount as app.billing_amount_text does", () => {
    expect(billingAmountText(123456)).toBe("₪ 1,234.56");
    expect(billingAmountText(5)).toBe("₪ 0.05");
    expect(billingAmountText(100000000)).toBe("₪ 1,000,000.00");
  });

  it("a name holding a link is never written; a bad day or amount writes nothing", () => {
    const mail = buildBillingNoticeEmail({ ...base, kind: "charge_failed", businessName: "evil.com", firstName: "a@b.co" })!;
    expect(mail.text).not.toContain("evil.com");
    expect(mail.text.split("\n")[0]).toBe("שלום,");
    expect(buildBillingNoticeEmail({ ...base, kind: "charge_failed", day: "2026-02-30" })).toBeNull();
    expect(buildBillingNoticeEmail({ ...base, kind: "charge_failed", amountAgorot: 0 })).toBeNull();
  });

  it("the kinds mirror the migration's payload rule", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021384_billing_notice_emails.sql"), "utf8");
    expect(sql).toContain("(p_payload ->> 'kind') in ('charge_failed', 'renewal_failed', 'renewal_final')");
    expect([...BILLING_NOTICE_KINDS]).toEqual(["charge_failed", "renewal_failed", "renewal_final"]);
  });
});

describe("the billing.notice handler", () => {
  const job = { id: "j1", lease: "l", kind: "billing.notice" as const, organization_id: org, payload: { request_id: org, user_id: user, kind: "charge_failed" }, attempt: 1 };
  const answer = { to: "owner@example.com", first_name: "דנה", business_name: "עסק", kind: "charge_failed", amount_agorot: 11800, day: "2026-11-25" };

  it("parses only the composer's own shape", () => {
    expect(parseBillingNoticeComposed(answer)).toEqual({ ok: true, to: "owner@example.com", firstName: "דנה", businessName: "עסק", kind: "charge_failed", amountAgorot: 11800, day: "2026-11-25" });
    expect(parseBillingNoticeComposed({ ...answer, kind: "promo" })).toBeNull();
    expect(parseBillingNoticeComposed({ ...answer, amount_agorot: 1.5 })).toBeNull();
    expect(parseBillingNoticeComposed({ ...answer, day: "tomorrow" })).toBeNull();
    expect(parseBillingNoticeComposed({ refused: "not_owner" })).toEqual({ ok: false, code: "not_owner" });
    expect(parseBillingNoticeComposed(null)).toBeNull();
  });

  it("sends the service text from מקסוז with no reply-to or unsubscribe header; a refusal sends nothing", async () => {
    const sent: OutgoingMessage[] = [];
    const provider = { name: "fake", channel: "email" as const, send: async (m: OutgoingMessage) => (sent.push(m), { ok: true as const, providerId: "p1" }) };
    const done = await createBillingNoticeHandler({ provider, siteOrigin: () => "https://mexuzsystem.com", compose: async () => answer })(job);
    expect(done).toEqual({ status: "done", receipt: { provider: "fake", providerMessageId: "p1" } });
    expect(sent[0]).toMatchObject({ channel: "email", purpose: "service", messageType: null, recordType: "user", recordId: user });
    const mail = sent[0].emailContent!;
    expect(mail).toMatchObject({ to: "owner@example.com", fromName: "מקסוז", replyTo: null, listUnsubscribe: null, attachments: [] });
    expect(mail.links).toEqual([plan]);

    const refused = await createBillingNoticeHandler({ provider, siteOrigin: () => "https://mexuzsystem.com", compose: async () => ({ refused: "changed" }) })(job);
    expect(refused).toMatchObject({ status: "failed", final: true, receipt: { provider: null, errorCode: "changed" } });
    const stale = await createBillingNoticeHandler({ provider, siteOrigin: () => "https://mexuzsystem.com", compose: async () => ({ refused: "stale" }) })(job);
    expect(stale).toEqual({ status: "failed", error: "stale lease" });
    expect(sent).toHaveLength(1);
  });
});
