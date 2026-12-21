import { describe, expect, it, vi } from "vitest";

import { buildForwardEmail, FORWARD_EMAIL_WORDING } from "@/features/inbound-email/forward-email";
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
    const email = buildForwardEmail({ businessName: "עסק", recordKind: "contact", recordName: "דנה\u202e", subject: "Re: x", text: "שלום", senderVerified: false, link: "https://app.test/o/1/contacts/2" });
    expect(email?.subject).toBe("תשובה מהלקוח: Re: x");
    expect(email?.text).toContain("איש הקשר דנה");
    expect(email?.text).not.toContain("\u202e");
    expect(email?.text).toContain("השולח לא אומת");
    expect(email?.text.endsWith("שלום")).toBe(true);
    expect(email?.links).toEqual(["https://app.test/o/1/contacts/2"]);
    expect(buildForwardEmail({ businessName: "עסק", recordKind: "lead", recordName: "", subject: null, text: "", senderVerified: true, link: "javascript:x" })).toBeNull();
    expect(FORWARD_EMAIL_WORDING).toBe("forward-draft-1");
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
