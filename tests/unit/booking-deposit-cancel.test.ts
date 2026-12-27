import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MERGE_FIELD_NAMES } from "@/features/message-templates/fields";
import { SERVICE_TYPE_FIELDS, messageTemplateProblem } from "@/features/message-templates/service-rule";
import { BOOKING_DEPOSIT_WORDING_VERSION, DEFAULT_BOOKING_DEPOSIT_TEMPLATES, isSystemOnlyType } from "@/features/message-templates/templates";
import { REFUSED } from "@/features/messaging/timeline-entry";

const dir = join(process.cwd(), "supabase/migrations");
const migration = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_booking_deposit_cancel.sql"))!), "utf8");

// CAL-16 follow-up (owner's answer (960) ב): an unpaid deposit cancels the booking; the reminder an hour before
describe("the unpaid deposit's reminder (CAL-16, owner (960) ב)", () => {
  it("the DRAFT templates equal the migration's seed", () => {
    const seed = migration.slice(migration.indexOf("function app.seed_booking_deposit_templates"));
    const sms = seed.match(/v_sms_body constant text := '([^']+)';/)![1];
    const emailSql = seed.match(/v_email_body constant text := ([\s\S]+?);\nbegin/)![1];
    const email = [...emailSql.matchAll(/'([^']*)'|chr\(10\)/g)].map((m) => (m[1] === undefined ? "\n" : m[1])).join("");
    for (const t of DEFAULT_BOOKING_DEPOSIT_TEMPLATES) {
      expect(t.body).toBe(t.channel === "sms" ? sms : email);
      expect(t.messageType).toBe("booking_deposit");
      expect(migration).toContain(`'${t.name}'`);
      if (t.subject) expect(migration).toContain(`'${t.subject}'`);
    }
    expect(migration).toContain(`'${BOOKING_DEPOSIT_WORDING_VERSION}'`);
    expect(DEFAULT_BOOKING_DEPOSIT_TEMPLATES.map((t) => t.channel).sort()).toEqual(["email", "sms"]);
  });

  it("the payment link is a field of the type only; the texts pass the service rule; the type is never picked", () => {
    expect(MERGE_FIELD_NAMES).toContain("קישור לתשלום");
    expect(SERVICE_TYPE_FIELDS.booking_deposit).toContain("depositPayLink");
    expect(isSystemOnlyType("booking_deposit")).toBe(true);
    for (const t of DEFAULT_BOOKING_DEPOSIT_TEMPLATES) {
      expect(messageTemplateProblem({ channel: t.channel, messageType: t.messageType, subject: t.subject, body: t.body, noticeKind: t.noticeKind })).toBeNull();
      expect(messageTemplateProblem({ channel: t.channel, messageType: "meeting_reminder", subject: t.subject, body: t.body, noticeKind: null })).toBe("field_not_allowed");
    }
  });

  it("the SMS stays under the 300-character service cap with a 120-character business name and a short provider page", () => {
    const sms = DEFAULT_BOOKING_DEPOSIT_TEMPLATES.find((t) => t.channel === "sms")!.body;
    const english = migration.match(/\(29, 'deposit_reminder', 'sms'[^\n]*\n\s+'([^']+)'\)/)![1];
    for (const body of [sms, english]) {
      const filled = body
        .replace("{שם העסק}", "א".repeat(120))
        .replace("{תאריך}", "יום שני, 28 בדצמבר")
        .replace("{שעה}", "10:30")
        .replace("{סכום}", "1,000 ₪")
        .replace("{קישור לתשלום}", "https://pay.example.test/abcdefgh");
      expect(filled.length, body).toBeLessThanOrEqual(300);
      expect(filled).not.toMatch(/\{[^}]+\}/);
    }
  });

  it("every refusal code of the composers' rule reads in Hebrew on the timeline", () => {
    const refusal = migration.slice(migration.indexOf("function app.booking_deposit_refusal"), migration.indexOf("revoke all on function app.booking_deposit_refusal"));
    const codes = [...refusal.matchAll(/return '([a-z_]+)';/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(6);
    for (const code of codes) expect(REFUSED[code], code).toBeDefined();
  });
});
