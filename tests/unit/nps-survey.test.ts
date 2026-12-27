import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_NPS_SURVEY_TEMPLATES, NPS_SURVEY_WORDING_VERSION } from "@/features/message-templates/templates";
import { messageTemplateProblem } from "@/features/message-templates/service-rule";
import { npsSurveySendResult, NPS_SURVEY_REFUSALS } from "@/features/nps/nps";
import { npsAnswerFrom, NPS_LINK_TOKEN, publicNpsFrom } from "@/features/nps-survey/public";
import { npsTexts } from "@/features/nps-survey/texts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../..");
const sql = () => {
  const dir = join(root, "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith("_nps_survey_page.sql")) as string;
  return readFileSync(join(dir, file), "utf8");
};

// RET-03 follow-up (owner's answers (923) א, (976) ב, (977) א): the survey message's templates, the page's parsing and the
// staff send's refusals.
describe("NPS survey page (RET-03 follow-up)", () => {
  it("the DRAFT templates equal app.seed_nps_survey_templates", () => {
    const text = sql();
    const sms = DEFAULT_NPS_SURVEY_TEMPLATES.find((t) => t.channel === "sms");
    const email = DEFAULT_NPS_SURVEY_TEMPLATES.find((t) => t.channel === "email");
    expect(text).toContain(`v_sms_body constant text := '${sms?.body}';`);
    expect(text).toContain(`v_email_body constant text := '${email?.body}';`);
    expect(text).toContain(`'${email?.subject}'`);
    expect(text).toContain(`'${NPS_SURVEY_WORDING_VERSION}'`);
    for (const t of DEFAULT_NPS_SURVEY_TEMPLATES) expect(text).toContain(`'${t.name}'`);
  });

  it("the templates pass the judged-type rule (closed fields, no outside link, the service length cap)", () => {
    for (const t of DEFAULT_NPS_SURVEY_TEMPLATES) {
      expect(messageTemplateProblem({ channel: t.channel, messageType: "nps_survey", subject: t.subject, body: t.body }), t.name).toBeNull();
    }
    // {קישור לסקר} belongs to the survey only
    expect(messageTemplateProblem({ channel: "sms", messageType: "review_request", subject: null, body: "שלום {קישור לסקר}" })).toBe("field_not_allowed");
  });

  it("reads the page's answer and the customer's answer defensively", () => {
    expect(NPS_LINK_TOKEN.test("a".repeat(64))).toBe(true);
    expect(NPS_LINK_TOKEN.test("A".repeat(64))).toBe(false);
    const page = publicNpsFrom({ status: "open", business: "עסק", brand: { logo: null, color: "#112233" }, built_with: true, locale: "en", notice: { name: "עסק", email: "a@b.co", phone: null } });
    expect(page).toMatchObject({ status: "open", business: "עסק", color: "#112233", builtWith: true, locale: "en", notice: { business: "עסק", email: "a@b.co", phone: null } });
    expect(publicNpsFrom({ status: "weird" })).toBeNull();
    expect(npsAnswerFrom({ score: 7, comment: "  טוב  " })).toEqual({ score: 7, comment: "טוב" });
    expect(npsAnswerFrom({ score: 0, comment: "" })).toEqual({ score: 0, comment: null });
    expect(npsAnswerFrom({ score: 11 })).toBeNull();
    expect(npsAnswerFrom({ score: 7.5 })).toBeNull();
    expect(npsAnswerFrom({ score: "7" })).toBeNull();
    expect(npsAnswerFrom({ score: 7, comment: "x".repeat(501) })).toBeNull();
    expect(npsAnswerFrom({ score: 7, comment: 3 })).toBeNull();
  });

  it("every refusal of public.nps_survey_send has the person's words; the page speaks Hebrew and English", () => {
    for (const reason of ["not_found", "not_permitted", "feature_off", "rate", "open", "no_address", "no_consent", "no_template", "no_english_template", "business_details", "unavailable"]) {
      expect(NPS_SURVEY_REFUSALS[reason], reason).toBeTruthy();
      expect(sql()).toContain(`'${reason}'`);
    }
    expect(npsSurveySendResult({ ok: true, channel: "sms" })).toEqual({ ok: true, channel: "sms" });
    expect(npsSurveySendResult({ ok: false, reason: "zzz" }).ok).toBe(false);
    expect(npsTexts("en").question("Acme")).toContain("Acme");
    expect(npsTexts("he").question("עסק")).toContain("עסק");
  });
});
