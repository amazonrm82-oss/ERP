import { describe, expect, it, vi } from "vitest";

import { buildForwardEmail, FORWARD_EMAIL_WORDING, forwardFooter } from "@/features/inbound-email/forward-email";
import { createForwardHandler, parseForwardComposed } from "@/features/inbound-email/forward-handler";
import type { ClaimedJob } from "@/features/jobs/registry";
import { queuedMessage, replyPathText } from "@/features/record-email/logic";

const ID = "11111111-1111-4111-8111-111111111111";
const answer = {
  to: "rep@biz.test",
  business_name: "עסק",
  record_kind: "lead",
  record_id: ID,
  record_name: "דנה",
  subject: "Re: הצעה",
  text: "מתאים לי\nתודה",
  sender_verified: true,
};
const job: ClaimedJob = { id: ID, lease: ID, kind: "email.forward", organization_id: ID, payload: { message_id: ID, user_id: ID }, attempt: 1 } as ClaimedJob;

describe("owner (783) א: a customer's reply forwarded to the person", () => {
  it("parses the composer strictly", () => {
    expect(parseForwardComposed(answer)).toMatchObject({ ok: true, recordKind: "lead", senderVerified: true });
    expect(parseForwardComposed({ refused: "person_gone" })).toEqual({ ok: false, code: "person_gone" });
    expect(parseForwardComposed({ refused: "Bad!" })).toBeNull();
    expect(parseForwardComposed({ ...answer, to: "a@b.test, c@d.test" })).toBeNull();
    expect(parseForwardComposed({ ...answer, record_kind: "deal" })).toBeNull();
    expect(parseForwardComposed({ ...answer, record_id: "x" })).toBeNull();
    expect(parseForwardComposed({ ...answer, sender_verified: "yes" })).toBeNull();
  });

  it("writes a fixed Hebrew header, the link and the stored text, plain", () => {
    const email = buildForwardEmail({ businessName: "עסק", recordKind: "contact", recordName: "דנה\u202e", subject: "Re: x", text: "שלום", senderVerified: false, link: "https://app.test/o/1/contacts/2", stored: true, bccAddress: null });
    expect(email?.subject).toBe("תשובה מהלקוח: Re: x");
    expect(email?.text).toContain("איש הקשר דנה");
    expect(email?.text).not.toContain("\u202e");
    expect(email?.text).toContain("השולח לא אומת");
    expect(email?.text).toContain("\nשלום\n");
    // (808) ג: the fixed last line, without a BCC address when the person has none
    expect(email?.text.endsWith("תשובה שתשלחו מהתיבה האישית לא תירשם במקסוז.")).toBe(true);
    expect(email?.text).toContain("התשובה נשמרה ברשומה במקסוז");
    expect(email?.links).toEqual(["https://app.test/o/1/contacts/2"]);
    expect(buildForwardEmail({ businessName: "עסק", recordKind: "lead", recordName: "", subject: null, text: "", senderVerified: true, link: "javascript:x", stored: true, bccAddress: null })).toBeNull();
    expect(FORWARD_EMAIL_WORDING).toBe("forward-draft-2");
  });

  it("sends through the email provider with no reply-to, and a refusal sends nothing", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerId: "p1" }));
    const provider = { name: "fake", channel: "email" as const, composes: true, send };
    const handler = createForwardHandler({ compose: async () => answer, provider, siteOrigin: () => "https://app.test" });
    expect(await handler(job)).toMatchObject({ status: "done" });
    expect(send).toHaveBeenCalledTimes(1);
    const sent = (send.mock.calls[0] as unknown as [{ emailContent: { to: string; replyTo: string | null; text: string; attachments: unknown[] } }])[0].emailContent;
    expect(sent).toMatchObject({ to: "rep@biz.test", replyTo: null, attachments: [] });
    expect(sent.text).toContain(`https://app.test/o/${ID}/leads/${ID}`);
    const refused = createForwardHandler({ compose: async () => ({ refused: "record_gone" }), provider, siteOrigin: () => "https://app.test" });
    expect(await refused(job)).toMatchObject({ status: "failed", final: true });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("the card says where a reply goes", () => {
    expect(replyPathText(true)).toContain("חוזרת למערכת");
    expect(replyPathText(true)).toContain("מועברת");
    expect(replyPathText(false)).toContain("לאימייל שלכם");
    expect(queuedMessage(false, true)).toContain("חוזרת למערכת");
  });
});

describe("owners (807) ב, (808) ג: the forward of a reply that was not stored, its Reply-To and the BCC line", () => {
  const bcc = `bcc-${"a".repeat(32)}`;
  const full = { ...answer, stored: false, reply_to: "cust@example.com", bcc_local_part: bcc };

  it("parses the new fields strictly; a 021548 answer reads as stored, no Reply-To, no BCC", () => {
    expect(parseForwardComposed(answer)).toMatchObject({ ok: true, stored: true, replyTo: null, bccLocalPart: null });
    expect(parseForwardComposed(full)).toMatchObject({ ok: true, stored: false, replyTo: "cust@example.com", bccLocalPart: bcc });
    expect(parseForwardComposed({ ...full, reply_to: "a@b.test, c@d.test" })).toBeNull();
    expect(parseForwardComposed({ ...full, reply_to: 5 })).toBeNull();
    expect(parseForwardComposed({ ...full, bcc_local_part: "leads-x" })).toBeNull();
    expect(parseForwardComposed({ ...full, stored: "no" })).toBeNull();
  });

  it("the footer names the person's BCC address only when they have one", () => {
    expect(forwardFooter(null)).toBe("תשובה שתשלחו מהתיבה האישית לא תירשם במקסוז.");
    expect(forwardFooter(`${bcc}@in.mexuz.test`)).toBe(`תשובה שתשלחו מהתיבה האישית לא תירשם במקסוז. כדי שתירשם, הוסיפו בהעתק את כתובת ה-BCC שלכם: ${bcc}@in.mexuz.test`);
    const email = buildForwardEmail({ businessName: "עסק", recordKind: "lead", recordName: "דנה", subject: null, text: "x", senderVerified: true, link: "https://app.test/o/1/leads/2", stored: false, bccAddress: `${bcc}@in.mexuz.test` });
    expect(email?.text).toContain("לא נשמרה ברשומה במקסוז");
    expect(email?.text).not.toContain("השולח לא אומת");
    expect(email?.text.endsWith(`${bcc}@in.mexuz.test`)).toBe(true);
    // anything but a bcc- address on a plain host is left out
    const odd = buildForwardEmail({ businessName: "עסק", recordKind: "lead", recordName: "דנה", subject: null, text: "x", senderVerified: true, link: "https://app.test/o/1/leads/2", stored: true, bccAddress: "evil@x.test" });
    expect(odd?.text.endsWith("לא תירשם במקסוז.")).toBe(true);
  });

  it("sends with the customer's address as the Reply-To and the BCC line on the inbound domain", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerId: "p1" }));
    const provider = { name: "fake", channel: "email" as const, composes: true, send };
    const handler = createForwardHandler({ compose: async () => full, provider, siteOrigin: () => "https://app.test", inboundDomain: () => "in.mexuz.test" });
    expect(await handler(job)).toMatchObject({ status: "done" });
    const sent = (send.mock.calls[0] as unknown as [{ emailContent: { replyTo: string | null; text: string; fromName: string } }])[0].emailContent;
    expect(sent.replyTo).toBe("cust@example.com");
    expect(sent.fromName).toBe("עסק");
    expect(sent.text.endsWith(`${bcc}@in.mexuz.test`)).toBe(true);
    // no inbound domain configured: the line ends after its first sentence
    const bare = createForwardHandler({ compose: async () => full, provider, siteOrigin: () => "https://app.test", inboundDomain: () => null });
    await bare(job);
    const second = (send.mock.calls[1] as unknown as [{ emailContent: { text: string } }])[0].emailContent;
    expect(second.text.endsWith("לא תירשם במקסוז.")).toBe(true);
  });
});
