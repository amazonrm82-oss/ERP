import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MERGE_FIELD_NAMES } from "@/features/message-templates/fields";
import { NOTICE_KIND_FIELDS, messageTemplateProblem } from "@/features/message-templates/service-rule";
import { DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES, RECURRING_CARD_UPDATE_WORDING_VERSION } from "@/features/message-templates/templates";
import { REFUSED } from "@/features/messaging/timeline-entry";

const dir = join(process.cwd(), "supabase/migrations");
const migration = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_recurring_card_update_notice.sql"))!), "utf8");

// SUB-08, owner (789) ב: the card-update notice after a failed automatic recurring charge
describe("the card-update notice's templates and rules (SUB-08, 789 ב)", () => {
  it("the DRAFT templates equal the migration's seed", () => {
    const bodies = {
      sms: migration.match(/v_sms_body constant text := '([^']+)';/)![1],
      email: migration.match(/v_email_body constant text := '([^']+)';/)![1],
    };
    for (const t of DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES) {
      expect(t.body).toBe(bodies[t.channel as "sms" | "email"]);
      expect(t.messageType).toBe("collection");
      expect(migration).toContain(`'${t.name}'`);
      if (t.subject) expect(migration).toContain(`'${t.subject}'`);
    }
    expect(migration).toContain(`'${RECURRING_CARD_UPDATE_WORDING_VERSION}'`);
    expect(DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES.map((t) => t.channel).sort()).toEqual(["email", "sms"]);
  });

  it("the link field is a merge field and allowed only on the system's mark", () => {
    expect(MERGE_FIELD_NAMES).toContain("קישור לעדכון כרטיס");
    expect(NOTICE_KIND_FIELDS.collection?.recurring_card_update).toEqual(["cardUpdateLink"]);
    for (const t of DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES) {
      expect(messageTemplateProblem({ channel: t.channel, messageType: t.messageType, subject: t.subject, body: t.body, noticeKind: t.noticeKind })).toBeNull();
      expect(messageTemplateProblem({ channel: t.channel, messageType: t.messageType, subject: t.subject, body: t.body, noticeKind: null })).toBe("field_not_allowed");
    }
  });

  it("every refusal code of the composer's branch reads in Hebrew on the timeline", () => {
    const refusal = migration.slice(migration.indexOf("function app.recurring_card_update_refusal"), migration.indexOf("revoke all on function app.recurring_card_update_refusal"));
    const codes = [...refusal.matchAll(/return '([a-z_]+)';/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(5);
    for (const code of [...codes, "page_gone", "template_changed"]) expect(REFUSED[code], code).toBeDefined();
  });
});
