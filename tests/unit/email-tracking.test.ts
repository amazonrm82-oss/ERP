import { describe, expect, it } from "vitest";

import { emailTrackingLine, EMAIL_TRACKING_TEXTS, lastTrackedAt } from "@/features/message-sending/email-tracking";
import { emailHtml } from "@/features/messaging/providers/resend";
import { parseComposedEmail, parseEmailTracking } from "@/features/messaging/send-handler";
import { queuedEmails } from "@/features/record-email/logic";
import { redactPublicPath } from "@/lib/request-error-log";

const T1 = "a".repeat(64);
const T2 = "b".repeat(64);
const OPEN = `https://mexuz.test/api/email/o/${T1}`;
const CLICK = `https://mexuz.test/api/email/c/${T2}`;
const REVIEW = "https://g.page/r/review-me";

const answer = (extra: Record<string, unknown> = {}) => ({
  to: "ron@example.test",
  from_name: "העסק",
  subject: "שלום",
  text: `שלום\n${REVIEW}`,
  reply_to: null,
  list_unsubscribe: null,
  links: [REVIEW],
  attachments: [],
  ...extra,
});

describe("EML-06, owner (782) א: open and click counts", () => {
  it("reads the composer's tracking strictly; none while the business has it off", () => {
    expect(parseEmailTracking(undefined, [])).toBeNull();
    expect(parseEmailTracking({ open: OPEN, links: { [REVIEW]: CLICK } }, [REVIEW])).toEqual({ open: OPEN, links: { [REVIEW]: CLICK } });
    // a redirect for a link the email does not list is dropped
    expect(parseEmailTracking({ open: OPEN, links: { "https://other.example": CLICK } }, [REVIEW])).toEqual({ open: OPEN, links: {} });
    for (const bad of [{ open: "https://evil.example/x.gif", links: {} }, { open: OPEN, links: { [REVIEW]: "https://evil.example" } }, { open: OPEN }, "x", []]) {
      expect(parseEmailTracking(bad, [REVIEW])).toBe("invalid");
    }
    const parsed = parseComposedEmail(answer({ tracking: { open: OPEN, links: { [REVIEW]: CLICK } } }));
    expect(parsed?.ok && parsed.content.tracking).toEqual({ open: OPEN, links: { [REVIEW]: CLICK } });
    expect(parseComposedEmail(answer({ tracking: { open: "javascript:alert(1)", links: {} } }))).toBeNull();
    const off = parseComposedEmail(answer());
    expect(off?.ok && off.content).not.toHaveProperty("tracking");
  });

  it("puts the pixel and the redirect in the HTML part only; the shown link stays the link itself", () => {
    const html = emailHtml(`שלום\n${REVIEW}`, [REVIEW], { open: OPEN, links: { [REVIEW]: CLICK } });
    expect(html).toContain(`<a href="${CLICK}">${REVIEW}</a>`);
    expect(html).toContain(`<img src="${OPEN}" width="1" height="1" alt=""`);
    const plain = emailHtml(`שלום\n${REVIEW}`, [REVIEW]);
    expect(plain).toContain(`<a href="${REVIEW}">${REVIEW}</a>`);
    expect(plain).not.toContain("<img");
  });

  it("hides the token in logged paths", () => {
    expect(redactPublicPath(`/api/email/o/${T1}`)).toBe("/api/email/o/[token]");
    expect(redactPublicPath(`/api/email/c/${T2}`)).toBe("/api/email/c/[token]");
  });

  it("shows counts on the card's list, and tells the privacy duty before it is switched on", () => {
    const [row] = queuedEmails([
      { job_id: "a", created_at: "2026-12-21T08:00:00Z", state: "sent", opens: 3, clicks: 1, last_opened_at: "2026-12-21T09:00:00Z", last_clicked_at: "2026-12-21T10:00:00Z" },
    ]);
    expect(row).toMatchObject({ opens: 3, clicks: 1 });
    expect(emailTrackingLine(row.opens, row.clicks)).toBe("נפתח 3 פעמים · הקליקו על קישור");
    expect(emailTrackingLine(1, 0)).toBe("נפתח");
    expect(emailTrackingLine(0, 0)).toBeNull();
    expect(lastTrackedAt(row.lastOpenedAt, row.lastClickedAt)).toBe("2026-12-21T10:00:00Z");
    expect(queuedEmails([{ job_id: "a", created_at: "2026-12-21T08:00:00Z", state: "sent", opens: -1, clicks: "2" }])[0]).toMatchObject({ opens: 0, clicks: 0 });
    expect(EMAIL_TRACKING_TEXTS.privacy).toMatch(/מידע אישי/);
    expect(EMAIL_TRACKING_TEXTS.privacy).toMatch(/מדיניות הפרטיות/);
    expect(EMAIL_TRACKING_TEXTS.intro).toMatch(/בלי כתובת IP/);
  });
});
