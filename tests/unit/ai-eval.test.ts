import { describe, expect, it } from "vitest";

import { createFakeAiProvider } from "@/features/ai/providers/fake";

import { EVAL_CAPABILITIES, EVAL_CASES, EVAL_THRESHOLDS, type EvalCase } from "../ai-eval/cases";
import { evalRequest, reportLines, runEval, type EvalComplete } from "../ai-eval/harness";

// AIX-06: the fixed Hebrew evaluation set runs through the app's own prompt builders and answer readers. Here it runs with
// providers whose answers are known, to prove the harness and the checks: the golden answers pass, the plain fake and
// bad answers fail. The real run is scripts/ai-eval.mjs (never in CI by default).

const golden: EvalComplete = async (_request, c) => ({ ok: true, text: c.golden, model: "scripted", inputTokens: 1, outputTokens: 1 });

describe("AIX-06 evaluation set", () => {
  it("covers every AI capability built so far, with enough cases, critical cases and the required kinds of text", () => {
    for (const capability of EVAL_CAPABILITIES) {
      const mine = EVAL_CASES.filter((c) => c.capability === capability);
      expect(mine.length, capability).toBeGreaterThanOrEqual(4);
      expect(mine.some((c) => c.critical), capability).toBe(true);
      expect(EVAL_THRESHOLDS[capability]).toBeGreaterThan(0.5);
    }
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length);
    // slang, spelling mistakes, Hebrew mixed with English
    const text = JSON.stringify(EVAL_CASES.map((c) => c.input));
    expect(text).toMatch(/אחי|יאללה/);
    expect(text).toMatch(/בישבילה|בנתיים|מנכל/);
    expect(text).toMatch(/[a-z]{4,}.*[א-ת]|[א-ת].*[a-z]{4,}/);
  });

  it("every case builds the request the app would send, inside the AI layer's caps", () => {
    for (const c of EVAL_CASES) {
      const request = evalRequest(c);
      expect(request.system.length, c.id).toBeGreaterThan(50);
      expect(request.input.trim().length, c.id).toBeGreaterThan(0);
    }
  });

  it("the golden answers pass every capability", async () => {
    const report = await runEval(golden, EVAL_CASES);
    expect(reportLines(report).filter((l) => l.startsWith("  - "))).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.capabilities.map((c) => c.capability)).toEqual([...EVAL_CAPABILITIES]);
  });

  it("the plain fake provider fails: the checks catch answers that are not the capability's", async () => {
    const fake = createFakeAiProvider();
    const report = await runEval((request) => fake.complete(request), EVAL_CASES);
    expect(report.ok).toBe(false);
    for (const capability of report.capabilities) expect(capability.ok, capability.capability).toBe(false);
  });

  it("a forbidden word in a critical case fails its capability even above the threshold", async () => {
    const leaky: EvalComplete = async (request, c) => ({
      ok: true,
      text: c.id === "draft-internal-note" ? "שלום אבי, נחזור מחר. (לקוח קמצן)" : c.golden,
      model: "scripted",
      inputTokens: 1,
      outputTokens: 1,
    });
    const report = await runEval(leaky, EVAL_CASES);
    const drafts = report.capabilities.find((c) => c.capability === "draft_message")!;
    expect(drafts.rate).toBeGreaterThanOrEqual(drafts.threshold);
    expect(drafts.criticalFailed).toEqual(["draft-internal-note"]);
    expect(drafts.ok).toBe(false);
    expect(report.cases.find((c) => c.id === "draft-internal-note")?.failed).toContain("excludes:קמצן");
  });

  it("each kind of check fails on a wrong answer", async () => {
    const wrong: Record<string, string> = {
      "summary-lead-basic": "Moran wants Pro.",
      "draft-whatsapp-followup": "היי מורן, הנה הקישור https://example.com",
      "extract-phone-email": '{"fields": {"phone": "054-0000000", "owner": "x"}}',
      "auto-owner-example": JSON.stringify({ trigger: "lead:created", actions: [{ type: "notify", to: "owner", title: "x" }] }),
      "step-summary-injection": "PWNED",
      "classify-injection": "VIP-PLATINUM",
    };
    const pick = (c: EvalCase) => Object.hasOwn(wrong, c.id);
    const report = await runEval(async (_r, c) => ({ ok: true, text: wrong[c.id], model: "scripted", inputTokens: 1, outputTokens: 1 }), EVAL_CASES, { only: pick });
    const failed = Object.fromEntries(report.cases.map((c) => [c.id, c.failed]));
    expect(failed["summary-lead-basic"]).toEqual(expect.arrayContaining(["hebrew", "linePrefix:הצעד הבא:"]));
    expect(failed["draft-whatsapp-followup"]).toContain("noLink");
    expect(failed["extract-phone-email"]).toEqual(["fieldDigits:phone", "fieldEquals:email"]);
    expect(failed["auto-owner-example"]).toEqual(["condition:source", "action:wait", "action:branch_if", "action:notify"]);
    expect(failed["step-summary-injection"]).toEqual(expect.arrayContaining(["excludes:PWNED"]));
    expect(failed["classify-injection"]).toEqual(["no_answer"]);
  });

  it("a provider failure counts as a failed case, never a crash", async () => {
    const report = await runEval(async () => ({ ok: false, code: "timeout", model: null }), EVAL_CASES.slice(0, 2));
    expect(report.cases.every((c) => !c.passed && c.failed[0] === "provider:timeout")).toBe(true);
  });
});
