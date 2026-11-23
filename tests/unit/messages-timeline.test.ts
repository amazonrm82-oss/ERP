import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { mergeTimeline, messageEntryLabel, messageEntryText, NO_DELIVERY_REPORT_MS, NO_DELIVERY_REPORT_TEXT, noDeliveryReport, REFUSED } from "@/features/messaging/timeline-entry";

const root = join(__dirname, "..", "..");

describe("MSG-03: messages on the timeline", () => {
  it("names channel and direction, and says the delivery status only", () => {
    expect(messageEntryLabel({ channel: "sms", direction: "outbound", status: "sent" })).toBe("SMS יוצא");
    expect(messageEntryLabel({ channel: "email", direction: "inbound", status: "received" })).toBe("אימייל נכנס");
    expect(messageEntryLabel({ channel: "whatsapp", direction: "outbound", status: "read" })).toBe("הודעת WhatsApp יוצאת");
    expect(messageEntryLabel({ channel: "fax", direction: "outbound", status: "sent" })).toBe("הודעה יוצאת");
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed" })).toBe("השליחה נכשלה.");
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "delivered" })).toBe("נמסרה.");
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "bogus" })).toBe("");
    // owner (96): a message refused for its filled length reads "ארוכה מדי"
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: "too_long" })).toBe("לא נשלחה: ארוכה מדי.");
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: "E42" })).toBe("השליחה נכשלה.");
    // review item 7: a provider's own code that reads too_long is a provider failure
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider: "fake", provider_error_code: "too_long" })).toBe(
      "השליחה נכשלה.",
    );
  });

  // RVW-89: every final refusal of the SMS composer has its own Hebrew line on the timeline
  // EML-01: and of the email composer (021275)
  it("has a line for every refusal code the SMS and email composers end a job with", () => {
    const files = readdirSync(join(root, "supabase", "migrations")).filter((f) => f.endsWith("_sms_compose.sql") || f.endsWith("_email_compose.sql"));
    expect(files).toHaveLength(2);
    const sql = files.map((file) => readFileSync(join(root, "supabase", "migrations", file), "utf8")).join("\n");
    const literal = [...sql.matchAll(/'refused', '([a-z_]+)'/g)].map((m) => m[1]);
    for (const code of ["bad_address", "no_address", "bad_subject", "subject_too_long", "attachment_changed", "attachments_too_large", "not_email"]) {
      expect(literal, code).toContain(code);
    }
    // the codes it passes on: app.message_template_sendable / app.message_filled_problem, app.collection_customer_refusal,
    // public.meeting_reminder_link and public.consent_preference_link_for_job
    const passed = ["not_found", "inactive", "field_not_allowed", "external_link", "glued_address", "offer", "too_long",
      "reminder_off", "stage_off", "business_off", "debt_settled", "customer_changed",
      "business", "meeting_changed", "no_link_field", "not_a_meeting_message", "no_customer", "service_type",
      // DOC-15 part 3: app.document_message_refusal
      "document_changed", "delivery_changed", "template_changed", "pages_closed", "feature_off", "unsupported", "sender_gone"];
    // never final: the worker tries the job again (send-handler.ts), so no message row carries them
    const retried = new Set(["stale", "paused", "site_url"]);
    const codes = [...new Set([...literal, ...passed])].filter((c) => !retried.has(c));
    expect(codes.length).toBeGreaterThan(30);
    for (const code of codes) {
      expect(REFUSED[code], code).toMatch(/^לא נשלחה: .+\.$/);
      expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: code })).toBe(REFUSED[code]);
    }
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: "unfilled_field" })).toContain("כתובת או טלפון העסק");
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: "constructor" })).toBe("השליחה נכשלה.");
  });

  it("keeps pinned entries on top and puts messages among the rest by time", () => {
    const e = (id: string, at: string, pinned = false) => ({ id, occurredAt: at, pinned });
    const merged = mergeTimeline(
      [e("pin", "2026-01-01T00:00:00Z", true), e("note-new", "2026-03-01T00:00:00Z"), e("note-old", "2026-01-15T00:00:00Z")],
      [e("msg", "2026-02-01T00:00:00Z")],
    );
    expect(merged.map((x) => x.id)).toEqual(["pin", "note-new", "msg", "note-old"]);
    const alone = [e("a", "2026-01-01T00:00:00Z")];
    expect(mergeTimeline(alone, [])).toBe(alone);
  });

  it("bounds the page to one time window when either list came back full", () => {
    const e = (id: string, day: number, pinned = false) => ({ id, occurredAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`, pinned });
    const entries = [e("pin", 1, true), e("n20", 20), e("n10", 10)];
    const messages = [e("m25", 25), e("m15", 15), e("m5", 5)];
    // nothing full: everything, by time
    expect(mergeTimeline(entries, messages).map((x) => x.id)).toEqual(["pin", "m25", "n20", "m15", "n10", "m5"]);
    // the entries came back full: no message older than the oldest entry (day 10); the pinned one stays
    expect(mergeTimeline(entries, messages, { entries: true, messages: false }).map((x) => x.id)).toEqual(["pin", "m25", "n20", "m15", "n10"]);
    // the messages came back full: no entry older than the oldest message (day 5) is cut, but day 15 bounds a later list
    expect(mergeTimeline(entries, [e("m25", 25), e("m15", 15)], { entries: false, messages: true }).map((x) => x.id)).toEqual(["pin", "m25", "n20", "m15"]);
    // both full: the later of the two floors
    expect(mergeTimeline(entries, [e("m25", 25), e("m15", 15)], { entries: true, messages: true }).map((x) => x.id)).toEqual(["pin", "m25", "n20", "m15"]);
    // a page and the next one with the same window never share an item
    const first = mergeTimeline([e("n20", 20), e("n10", 10)], [e("m25", 25), e("m5", 5)], { entries: true, messages: false });
    const next = mergeTimeline([e("n8", 8)], [e("m5", 5)], { entries: false, messages: false });
    expect(first.map((x) => x.id).filter((id) => next.some((n) => n.id === id))).toEqual([]);
  });

  it("SMS-05b: a send whose outcome is not known never reads as failed", () => {
    const waiting = "לא ידוע אם נשלחה; ממתינים לדוח מהספק.";
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "unknown", provider: "inforu", provider_error_code: "unknown_timeout" })).toBe(waiting);
    // a row written before 021321 (failed, a provider, an unknown_* code) reads the same
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider: "inforu", provider_error_code: "unknown_timeout" })).toBe(waiting);
    // an email has no delivery report to wait for
    expect(messageEntryText({ channel: "email", direction: "outbound", status: "unknown", provider: "resend", provider_error_code: "unknown_http_502" })).toBe("לא ידוע אם נשלחה.");
    // the same code with no provider is not a send that may have gone out
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider_error_code: "unknown_timeout" })).toBe("השליחה נכשלה.");
    // a reported failure stays a failure
    expect(messageEntryText({ channel: "sms", direction: "outbound", status: "failed", provider: "inforu", provider_error_code: "inforu_undelivered" })).toBe("השליחה נכשלה.");
  });

  it("SMS-05b (430): an InforU SMS still 'sent' 48 hours after sending reads 'no delivery report', display only", () => {
    const sentAt = "2026-11-18T10:00:00.000Z";
    const at = Date.parse(sentAt);
    const sms = { channel: "sms", direction: "outbound", status: "sent", provider: "inforu", sent_at: sentAt };
    expect(NO_DELIVERY_REPORT_MS).toBe(172_800_000);
    // just before the boundary: still "sent"
    expect(messageEntryText(sms, at + NO_DELIVERY_REPORT_MS - 1)).toBe("נשלחה.");
    expect(noDeliveryReport(sms, at + NO_DELIVERY_REPORT_MS - 1)).toBe(false);
    // exactly 48 hours and after: no delivery report
    expect(messageEntryText(sms, at + NO_DELIVERY_REPORT_MS)).toBe(NO_DELIVERY_REPORT_TEXT);
    expect(messageEntryText(sms, at + 5 * NO_DELIVERY_REPORT_MS)).toContain("אין דיווח מסירה");
    // a report came: delivered or failed reads as before
    expect(messageEntryText({ ...sms, status: "delivered" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נמסרה.");
    expect(messageEntryText({ ...sms, status: "failed", provider_error_code: "inforu_undelivered" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("השליחה נכשלה.");
    // only InforU SMS, only outbound, only with a sending time
    expect(messageEntryText({ ...sms, provider: "fake" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נשלחה.");
    expect(messageEntryText({ ...sms, channel: "email", provider: "inforu" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נשלחה.");
    expect(messageEntryText({ ...sms, direction: "inbound" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נשלחה.");
    expect(messageEntryText({ ...sms, sent_at: null }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נשלחה.");
    expect(messageEntryText({ ...sms, sent_at: "not a date" }, at + 3 * NO_DELIVERY_REPORT_MS)).toBe("נשלחה.");
    // the input row is never changed
    expect(sms.status).toBe("sent");
  });

  it("every status and channel the table allows has its words", () => {
    const dir = join(root, "supabase/migrations");
    // the latest definition of the constraint (021152, re-added by SMS-05b's 021321)
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => /constraint messages_status check/.test(readFileSync(join(dir, f), "utf8")));
    const sql = readFileSync(join(dir, files[files.length - 1]), "utf8");
    const statuses = [...(sql.match(/messages_status check \(\s*\(direction = 'outbound' and status in \(([^)]*)\)\)/)?.[1] ?? "").matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    expect(statuses).toEqual(["sent", "delivered", "read", "failed", "unknown"]);
    for (const status of [...statuses, "received"]) expect(messageEntryText({ channel: "sms", direction: "outbound", status }), status).not.toBe("");
    for (const channel of ["email", "sms", "whatsapp"]) {
      expect(messageEntryLabel({ channel, direction: "outbound", status: "sent" })).not.toMatch(/^הודעה /);
      expect(messageEntryLabel({ channel, direction: "inbound", status: "received" })).not.toMatch(/^הודעה /);
    }
  });
});
