// AUT-14 (owner (707) א): the OPS-04 handler of ai.step. Pure of the database: it gets the composer and the record function
// (public.ai_step_compose / public.ai_step_record, service_role, on the job's live lease) and the model provider. Every check
// lives in the database (the rule, the run, the record, AI on, the subprocessor entry, the business, the field and the
// automations' cap); a refusal sends nothing and ends the job. The queue holds ids only; the text is read by the composer
// from the job's own record and never logged, kept or returned by this handler.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import { aiStepAnswer, aiStepInput, aiStepSystem, aiStepTier, parseAiStepComposed, parseAiStepRecorded, type AiStepReady } from "./automation-step";
import type { AiProvider } from "./providers/types";

export type AiStepRecordInput = {
  outcome: "ok" | "refused" | "provider_error" | "timeout" | "not_sent";
  text: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  inputTrimmed: boolean;
  outputCut: boolean;
  // delta N5: with outcome not_sent only, the record and the rule's text did not fit the model's input (final)
  code?: "input_too_large";
};

// RVW-200 (c): what goes to public.ai_step_record is the checked answer only, never the model's raw text. An answer the
// check drops goes as null (the database refuses it, code empty), except a classification that named no option: its
// first line alone, at most 100 characters, goes, so the database (which judges only that line) answers not_an_option and
// the run log says the model picked none of the options.
export const AI_STEP_UNMATCHED_MAX = 100;

export function recordedText(ready: AiStepReady, text: string): string | null {
  const answer = aiStepAnswer(ready, text);
  if (answer !== null || ready.mode !== "classify") return answer;
  const first = Array.from(text.split(/\r\n?|\n/, 1)[0].trim()).slice(0, AI_STEP_UNMATCHED_MAX).join("").trim();
  return first === "" ? null : first;
}

export function createAiStepHandler(deps: {
  compose: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, input: AiStepRecordInput) => Promise<unknown>;
  provider: AiProvider;
}): JobHandler {
  return async (job) => {
    const composed = parseAiStepComposed(await deps.compose(job));
    if (!composed) return { status: "failed", error: "compose answered an unexpected shape" };
    if ("refused" in composed) {
      // a lease that ran out: the queue hands the job out again
      if (composed.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${composed.refused}`, final: true };
    }

    const prepared = aiStepInput(composed);
    if ("tooLarge" in prepared) {
      // delta N5: nothing is sent; the credit goes back and the step ends (it would never fit)
      const refused = parseAiStepRecorded(
        await deps.record(job, {
          outcome: "not_sent",
          text: null,
          model: null,
          inputTokens: null,
          outputTokens: null,
          inputTrimmed: false,
          outputCut: false,
          code: "input_too_large",
        }),
      );
      if (refused && "refused" in refused && refused.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: "failed input_too_large", final: true };
    }
    const { text: input, trimmed } = prepared;
    const result = await deps.provider.complete({
      tier: aiStepTier(composed),
      system: aiStepSystem(composed),
      input,
      maxTokens: composed.mode === "classify" ? 200 : undefined,
    });
    const answer = result.ok ? recordedText(composed, result.text) : null;
    const recorded = parseAiStepRecorded(
      await deps.record(job, {
        outcome: result.ok ? "ok" : result.code,
        text: answer,
        model: result.model,
        inputTokens: result.inputTokens ?? null,
        outputTokens: result.outputTokens ?? null,
        inputTrimmed: trimmed,
        outputCut: result.ok ? result.cut === true : false,
      }),
    );
    if (!recorded) return { status: "failed", error: "record answered an unexpected shape" };
    if ("refused" in recorded) {
      if (recorded.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "failed", error: `refused ${recorded.refused}`, final: true };
    }
    if ("code" in recorded) return { status: "failed", error: `${recorded.status} ${recorded.code}`, final: true };
    if (recorded.status === "done") return { status: "done" };
    // surely nothing ran at the provider (the credit went back): tried again later
    return { status: "failed", error: "not sent" };
  };
}
