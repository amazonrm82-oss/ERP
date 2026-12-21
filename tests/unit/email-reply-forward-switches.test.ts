import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EMAIL_REPLY_FORWARD_TEXTS, EMAIL_REPLY_PERSONAL_TEXTS } from "@/features/message-sending/email-reply-forward";
import { emailReplyForwardSchema } from "@/features/message-sending/schema";
import { EMAIL_FORWARD_OFF_TEXT, emailEntryText, emailForwardedLine } from "@/features/messaging/timeline-entry";
import { isNotificationKind, NOTIFICATION_KINDS } from "@/features/notifications/settings";

const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith("_email_reply_forward_switches.sql"));
  return readFileSync(join(dir, file as string), "utf8");
};

describe("owner (817) ב: switching the forward of customers' email replies off", () => {
  it("the owner's wording on the business switch and the person's switch", () => {
    expect(EMAIL_REPLY_FORWARD_TEXTS.label).toBe("להעביר תשובות של לקוחות גם לאימייל של הנציג");
    expect(EMAIL_REPLY_PERSONAL_TEXTS.label).toBe("לא להעביר אליי תשובות לקוחות באימייל");
  });

  it("the business switch is a checkbox (unticked = off)", () => {
    expect(emailReplyForwardSchema.parse({ email_reply_forward: "on" })).toEqual({ email_reply_forward: true });
    expect(emailReplyForwardSchema.parse({})).toEqual({ email_reply_forward: false });
  });

  it("the timeline says the reply was not forwarded while the business switch is off", () => {
    expect(EMAIL_FORWARD_OFF_TEXT).toBe("לא הועבר לאימייל (כבוי בהגדרות העסק)");
    expect(emailForwardedLine(["דנה"], true)).toBe(EMAIL_FORWARD_OFF_TEXT);
    expect(emailForwardedLine(["דנה"])).toBe("נשלח להעברה אל: דנה");
    const message = { channel: "email", direction: "inbound", status: "received" } as Parameters<typeof emailEntryText>[0];
    expect(emailEntryText(message, { subject: null, body: "תודה", attachmentCount: 0, forwardOff: true })).toBe(`תודה\n${EMAIL_FORWARD_OFF_TEXT}`);
  });

  it("the bell kind email_reply is in the settings list and in both kinds constraints, both defaults on", () => {
    expect(isNotificationKind("email_reply")).toBe(true);
    expect(NOTIFICATION_KINDS.find((k) => k.key === "email_reply")?.shown).toBe(true);
    const sql = migration();
    expect(sql).toMatch(/'conversation_assigned', 'email_reply'\)\) not valid;/);
    expect(sql.match(/'conversation_assigned', 'email_reply'\]/g)).toHaveLength(2);
    expect(sql).toContain("email_reply_forward boolean not null default true");
    expect(sql).toContain("email_reply_forward_off boolean not null default false");
  });
});
