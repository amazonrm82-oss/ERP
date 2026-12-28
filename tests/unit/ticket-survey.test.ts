import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_TICKET_SURVEY_TEMPLATES, TICKET_SURVEY_WORDING_VERSION } from "@/features/message-templates/templates";
import { messageTemplateProblem } from "@/features/message-templates/service-rule";
import { SERVICE_MESSAGE_TYPES } from "@/features/messaging/providers/types";
import { csatAnswerFrom, CSAT_LINK_TOKEN, publicCsatFrom } from "@/features/ticket-survey/public";
import { SURVEY_SKIP_TEXTS, surveyStateText, surveySummary } from "@/features/ticket-survey/staff";
import { csatTexts } from "@/features/ticket-survey/texts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../..");
const sql = (suffix: string) => {
  const dir = join(root, "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith(suffix)) as string;
  return readFileSync(join(dir, file), "utf8");
};

// TKT-05 (owner's answer (1031) א): the closed ticket's satisfaction survey: a SERVICE message, its templates, the page's
// parsing and the staff words.
describe("ticket satisfaction survey (TKT-05)", () => {
  it("is a service type, and the DRAFT templates equal app.seed_ticket_survey_templates", () => {
    expect(SERVICE_MESSAGE_TYPES).toContain("ticket_survey");
    const text = sql("_ticket_satisfaction_survey.sql");
    const sms = DEFAULT_TICKET_SURVEY_TEMPLATES.find((t) => t.channel === "sms");
    const email = DEFAULT_TICKET_SURVEY_TEMPLATES.find((t) => t.channel === "email");
    expect(text).toContain(`v_sms_body constant text := '${sms?.body}';`);
    expect(text).toContain(`v_email_body constant text := '${email?.body}';`);
    expect(text).toContain(`'${email?.subject}'`);
    expect(text).toContain(`'${TICKET_SURVEY_WORDING_VERSION}'`);
    for (const t of DEFAULT_TICKET_SURVEY_TEMPLATES) expect(text).toContain(`'${t.name}'`);
  });

  it("the templates pass the service rule; an offer or an outside link is refused", () => {
    for (const t of DEFAULT_TICKET_SURVEY_TEMPLATES) {
      expect(messageTemplateProblem({ channel: t.channel, messageType: "ticket_survey", subject: t.subject, body: t.body }), t.name).toBeNull();
    }
    expect(messageTemplateProblem({ channel: "sms", messageType: "ticket_survey", subject: null, body: "שלום {שם פרטי}, קבלו הטבה של 10%: {קישור לסקר}" })).toBe("offer");
    expect(messageTemplateProblem({ channel: "sms", messageType: "ticket_survey", subject: null, body: "שלום, דרגו אותנו ב-https://example.com" })).toBe("external_link");
    expect(messageTemplateProblem({ channel: "sms", messageType: "ticket_survey", subject: null, body: "שלום {סכום}" })).toBe("field_not_allowed");
  });

  it("reads the page's answer and the customer's answer defensively (a score 1..5)", () => {
    expect(CSAT_LINK_TOKEN.test("a".repeat(64))).toBe(true);
    const page = publicCsatFrom({ status: "open", business: "עסק", brand: { logo: null, color: "#112233" }, built_with: true, locale: "he", notice: { name: "עסק", email: null, phone: null } });
    expect(page).toMatchObject({ status: "open", business: "עסק", color: "#112233" });
    expect(publicCsatFrom({ status: "weird" })).toBeNull();
    expect(csatAnswerFrom({ score: 5, comment: "  מצוין  " })).toEqual({ score: 5, comment: "מצוין" });
    expect(csatAnswerFrom({ score: 1 })).toEqual({ score: 1, comment: null });
    expect(csatAnswerFrom({ score: 0 })).toBeNull();
    expect(csatAnswerFrom({ score: 6 })).toBeNull();
    expect(csatAnswerFrom({ score: 3.5 })).toBeNull();
    expect(csatAnswerFrom({ score: 4, comment: "x".repeat(501) })).toBeNull();
    for (const locale of ["he", "en"] as const) expect(csatTexts(locale).chooseScore).toMatch(/5/);
  });

  it("every skip reason of app.ticket_survey_queue has staff words; the summary rounds the average", () => {
    const text = sql("_ticket_satisfaction_survey.sql");
    for (const reason of Object.keys(SURVEY_SKIP_TEXTS)) expect(text, reason).toContain(`'${reason}'`);
    expect(surveyStateText({ state: "skipped", reason: "channel" })).toContain("לא נשלח");
    expect(surveySummary([])).toBeNull();
    expect(surveySummary([{ score: 5, responded_at: "2026-12-28" }, { score: 4, responded_at: "2026-12-01" }, { score: 4, responded_at: "2026-11-01" }])).toEqual({
      count: 3,
      average: 4.3,
      latest: 5,
      latestAt: "2026-12-28",
    });
  });
});
