import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MERGE_FIELD_NAMES } from "@/features/message-templates/fields";
import { SERVICE_TYPE_FIELDS, messageTemplateProblem } from "@/features/message-templates/service-rule";
import { CONSENT_CONFIRMATION_WORDING_VERSION, DEFAULT_CONSENT_CONFIRMATION_TEMPLATES, isSystemOnlyType } from "@/features/message-templates/templates";
import { REFUSED } from "@/features/messaging/timeline-entry";
import { preferencesPageFrom } from "@/features/preferences/model";

const dir = join(process.cwd(), "supabase/migrations");
const migration = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_double_opt_in.sql"))!), "utf8");

// CAP-07 double opt-in (owner's answer (3) א): the confirmation message of an awaiting public-form consent
describe("the double opt-in's templates and rules (CAP-07)", () => {
  it("the DRAFT templates equal the migration's seed", () => {
    const seed = migration.slice(migration.indexOf("function app.seed_consent_confirmation_templates"));
    const sms = seed.match(/v_sms_body constant text := '([^']+)';/)![1];
    // the email body is written in SQL with chr(10) for each line break
    const emailSql = seed.match(/v_email_body constant text := ([\s\S]+?);\nbegin/)![1];
    const email = [...emailSql.matchAll(/'([^']*)'|chr\(10\)/g)].map((m) => (m[1] === undefined ? "\n" : m[1])).join("");
    for (const t of DEFAULT_CONSENT_CONFIRMATION_TEMPLATES) {
      expect(t.body).toBe(t.channel === "sms" ? sms : email);
      expect(t.messageType).toBe("consent_confirm");
      expect(migration).toContain(`'${t.name}'`);
      if (t.subject) expect(migration).toContain(`'${t.subject}'`);
    }
    expect(migration).toContain(`'${CONSENT_CONFIRMATION_WORDING_VERSION}'`);
    expect(DEFAULT_CONSENT_CONFIRMATION_TEMPLATES.map((t) => t.channel).sort()).toEqual(["email", "sms"]);
  });

  it("the link field is a field of the type only (owner (888) ב); the texts pass the service rule; the type is never picked", () => {
    expect(MERGE_FIELD_NAMES).toContain("קישור לאישור");
    expect(SERVICE_TYPE_FIELDS.consent_confirm).toContain("confirmLink");
    expect(isSystemOnlyType("consent_confirm")).toBe(true);
    for (const t of DEFAULT_CONSENT_CONFIRMATION_TEMPLATES) {
      expect(messageTemplateProblem({ channel: t.channel, messageType: t.messageType, subject: t.subject, body: t.body, noticeKind: t.noticeKind })).toBeNull();
      // another service type never holds the confirmation link
      expect(messageTemplateProblem({ channel: t.channel, messageType: "requested_document", subject: t.subject, body: t.body, noticeKind: null })).toBe("field_not_allowed");
    }
  });

  it("the SMS stays under the 300-character service cap with a 120-character business name and the link", () => {
    const sms = DEFAULT_CONSENT_CONFIRMATION_TEMPLATES.find((t) => t.channel === "sms")!.body;
    const english = migration.match(/\(27, 'consent_confirmation', 'sms'[^\n]*\n\s+'([^']+)'\)/)![1];
    const link = `https://mexuzsystem.com/f/prefs/${"x".repeat(64)}`;
    for (const body of [sms, english]) {
      const filled = body.replace("{שם העסק}", "א".repeat(120)).replace("{קישור לאישור}", link);
      expect(filled.length, body).toBeLessThanOrEqual(300);
      expect(filled).not.toMatch(/\{[^}]+\}/);
    }
    // the Hebrew drafts speak in the plural throughout
    for (const t of DEFAULT_CONSENT_CONFIRMATION_TEMPLATES) expect(t.body).not.toMatch(/ביקשת[^ם]|סימנת[^ם]|ביקשת$/);
  });

  it("every refusal code of the composer's branch reads in Hebrew on the timeline", () => {
    const refusal = migration.slice(migration.indexOf("function app.consent_confirmation_refusal"), migration.indexOf("revoke all on function app.consent_confirmation_refusal"));
    const codes = [...refusal.matchAll(/return '([a-z_]+)';/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(5);
    for (const code of [...codes, "link"]) expect(REFUSED[code], code).toBeDefined();
  });

  it("the page reads `confirm` only when the database says so", () => {
    const base = { business: "עסק", channel: "email", full: true, channels: [{ channel: "email", state: "out", can_turn_on: true }] };
    expect(preferencesPageFrom({ ...base, confirm: true })?.confirm).toBe(true);
    expect(preferencesPageFrom(base)?.confirm).toBe(false);
    expect(preferencesPageFrom({ ...base, confirm: "yes" })?.confirm).toBe(false);
  });
});
