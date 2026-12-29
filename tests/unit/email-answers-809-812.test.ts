import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BCC_FILES_ELSEWHERE_TEXT, bccAttachmentsEntryId, bccEntryAttachmentLines, isBccEmailEntry } from "@/features/inbound-email/bcc-entry";
import { CAMPAIGN_CLICK_TEXTS, EMAIL_TRACKING_FEATURE, EMAIL_TRACKING_TEXTS } from "@/features/message-sending/email-tracking";
import { attachmentNotStoredLines, emailAttachmentLines, emailEntryText, emailForwardedLine } from "@/features/messaging/timeline-entry";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { planHintMessage } from "@/lib/errors";
import { PLAN_VALUES } from "@/lib/plan-keys";

const FIRST = "11111111-2222-4333-8444-555555555555";

describe("owner (810) ב: open counts from the basic plan up", () => {
  it("is its own key: basic, pro and business on, personal off; a built capability", () => {
    expect(EMAIL_TRACKING_FEATURE).toBe("email_tracking");
    expect(PLAN_VALUES.personal.features.email_tracking).toBe(false);
    expect(PLAN_VALUES.basic.features.email_tracking).toBe(true);
    expect(PLAN_VALUES.pro.features.email_tracking).toBe(true);
    expect(PLAN_VALUES.business.features.email_tracking).toBe(true);
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "email_tracking")).toMatchObject({ built: true });
    expect(EMAIL_TRACKING_TEXTS.notInPlan).toBe("זמין מחבילה בסיסית");
    expect(planHintMessage("feature:email_tracking")).toMatch(/מחבילה בסיסית/);
  });

  it("(809) א, as changed by (1058) ב: the switch card names opens; clicks are told on the links card, card emails included", () => {
    expect(EMAIL_TRACKING_TEXTS.title).not.toMatch(/הקלק/);
    expect(EMAIL_TRACKING_TEXTS.intro).not.toMatch(/הקלק/);
    expect(EMAIL_TRACKING_TEXTS.intro).toMatch(/גם באימייל מכרטיס הרשומה/);
    expect(CAMPAIGN_CLICK_TEXTS.intro).toMatch(/מכרטיס הרשומה/);
  });

  it("the settings form disables the switch without the key and lets a switch left on be turned off", () => {
    const form = readFileSync(join(process.cwd(), "src/features/message-sending/components/email-tracking-form.tsx"), "utf8");
    expect(form).toContain("disabled={!available && !enabled}");
  });
});

describe("owner (812) ב: one line per reason an attachment was not kept", () => {
  it("names the reason from the closed list, with the count, never a file name", () => {
    expect(attachmentNotStoredLines({ size: 1 })).toEqual(["קובץ מצורף לא נשמר: הקובץ ריק או גדול מ-25MB"]);
    expect(attachmentNotStoredLines({ type: 2, quota: 1 })).toEqual([
      "2 קבצים מצורפים לא נשמרו: סוג הקובץ לא נתמך",
      "קובץ מצורף לא נשמר: נגמר נפח האחסון של החבילה",
    ]);
    // two codes with one reason are one line; unknown codes and bad counts are left out
    expect(attachmentNotStoredLines({ provider: 1, unavailable: 2, "evil.pdf": 3, size: 0, quota: 1.5 })).toEqual([
      "3 קבצים מצורפים לא נשמרו: הקובץ לא התקבל מספק האימייל",
    ]);
    expect(attachmentNotStoredLines(null)).toEqual([]);
  });

  it("an inbound email keeps its stored count and the rest", () => {
    expect(emailAttachmentLines({ subject: null, body: null, attachmentCount: 2, storedFiles: 0, notStored: { too_many: 1 } })).toEqual([
      "קובץ מצורף לא נשמר: יותר מ-10 קבצים באימייל אחד",
      "(עוד קובץ אחד לא זמין)",
    ]);
  });
});

describe("owner (811) א and (812) ב on a BCC entry", () => {
  it("knows a BCC entry", () => {
    expect(isBccEmailEntry("email", { kind: "email_bcc" })).toBe(true);
    expect(isBccEmailEntry("note", { kind: "email_bcc" })).toBe(false);
    expect(isBccEmailEntry("email", null)).toBe(false);
  });

  it("the first entry says what was not kept; another entry says the files are on another record", () => {
    expect(bccEntryAttachmentLines({ kind: "email_bcc", attachments: 2, attachments_not_stored: { daily_limit: 1 } })).toEqual([
      "קובץ מצורף לא נשמר: הגעתם למכסת הקבצים היומית",
    ]);
    const other = { kind: "email_bcc", attachments: 1, attachments_on: { activity_id: FIRST, contact_id: FIRST } };
    expect(bccAttachmentsEntryId(other)).toBe(FIRST);
    expect(bccEntryAttachmentLines(other, true)).toEqual([BCC_FILES_ELSEWHERE_TEXT]);
    // review (low): nothing when the first entry holds no file the viewer reads
    expect(bccEntryAttachmentLines(other)).toEqual([]);
    expect(bccEntryAttachmentLines({ ...other, attachments_not_stored: { size: 1 } }, false)).toEqual(["קובץ מצורף לא נשמר: הקובץ ריק או גדול מ-25MB"]);
    expect(BCC_FILES_ELSEWHERE_TEXT).toBe("הקבצים המצורפים נשמרו ברשומה אחרת");
  });

  it("ignores a malformed pointer", () => {
    expect(bccAttachmentsEntryId({ attachments_on: { activity_id: "not-a-uuid" } })).toBeNull();
    expect(bccAttachmentsEntryId({ attachments_on: [FIRST] })).toBeNull();
    expect(bccEntryAttachmentLines({ kind: "email_bcc", attachments: 0 })).toEqual([]);
  });
});

describe("owner (814) ב: the timeline names whom a stored reply was forwarded to", () => {
  it("one line with the names; nothing when nobody", () => {
    expect(emailForwardedLine(["דנה כהן", "רון", "דנה כהן", " "])).toBe("נשלח להעברה אל: דנה כהן, רון");
    expect(emailForwardedLine([])).toBeNull();
    expect(emailForwardedLine(undefined)).toBeNull();
    const message = { channel: "email", direction: "inbound", status: "received" } as Parameters<typeof emailEntryText>[0];
    expect(emailEntryText(message, { subject: "Re", body: "תודה", attachmentCount: 0, forwardedTo: ["דנה"] })).toBe("נושא: Re\nתודה\nנשלח להעברה אל: דנה");
  });
});
