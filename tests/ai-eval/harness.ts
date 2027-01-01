// AIX-06: the harness of the fixed Hebrew evaluation set. Every case goes through the SAME code the app uses for that
// capability (its system text, its input blocks, its answer reader), then machine checks judge the answer. A capability
// passes when the share of its passing cases reaches its threshold and no critical case failed. No database and no credit:
// the harness calls the provider directly. Which provider answers is the caller's choice (a scripted one in the unit test,
// the configured one in scripts/ai-eval.mjs).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { draftInput, draftSystem, cleanDraft, splitEmailDraft } from "@/features/ai/draft-ai";
import { extractableFields, extractInput, extractSystem, parseExtraction } from "@/features/ai/extract-ai";
import { aiStepAnswer, aiStepInput, aiStepSystem, aiStepTier, type AiStepReady } from "@/features/ai/automation-step";
import { AI_ACTIONS, trimAiInput } from "@/features/ai/actions";
import { SUMMARY_SYSTEM, summaryInput } from "@/features/ai/record-ai";
import { cleanReply, replyInHebrew, replyInput, replySystem } from "@/features/ai/reply-ai";
import { mergeInput, mergeSystem, parseMergeSuggestions, type MergeSuggestion } from "@/features/data-quality/ai-merge";
import { parseQuestion, questionInput, questionSystem, type QuestionAnswer } from "@/features/reports/ai-question";
import { callNotesInput, callNotesSystem, parseCallNotes, type CallTaskProposal } from "@/features/ai/call-notes-ai";
import { CARD_SCAN_INPUT, cardScanFields, cardScanSystem, parseCardScan, scanRequestParts } from "@/features/ai/card-scan-ai";
import type { AiRequest, AiResult } from "@/features/ai/providers/types";
import { aiFilterInput, aiFilterSystem, parseAiFilter } from "@/features/list-filters/ai-filter";
import type { FilterTree } from "@/features/list-filters/model";
import type { NextAction } from "@/features/home/next-actions";
import { NEXT_ACTIONS_AI_SYSTEM, nextActionsAiInput, parseNextActionsOrder } from "@/features/home/next-actions-ai";
import { automationDraftInput, automationDraftSystem, parseAutomationDraft, type AutomationDraft } from "@/features/automations/ai-draft";

import { EVAL_QUESTION_LISTS, EVAL_CAPABILITIES, EVAL_FILTER_FIELDS, EVAL_FILTER_REFS, EVAL_ME, EVAL_LOOKUPS, EVAL_THRESHOLDS, EVAL_TODAY, type EvalCapability, type EvalCase, type EvalCheck } from "./cases";

/** What one answer became after the app's own reader. */
export type EvalOutcome = {
  // the provider failed, or the reader found nothing usable
  failure?: string;
  // the text a person would see (summary, draft, step's answer), cleaned like the app cleans it
  text?: string;
  // AI-05: the values the reader kept
  fields?: Record<string, string>;
  // AIX-04: the draft (or the reader's refusal)
  draft?: AutomationDraft;
  // AIX-07: the tasks the reader kept
  tasks?: CallTaskProposal[];
  // AI-07: the filter tree the reader kept
  filter?: FilterTree;
  // AIX-03: the order the reader kept (1-based)
  order?: number[];
  // AI-08: the report and filters the reader kept (null = no report)
  report?: QuestionAnswer | null;
  // AI-08: the merge suggestions the reader kept
  merge?: MergeSuggestion[];
};

export type CaseResult = { id: string; capability: EvalCapability; passed: boolean; critical: boolean; failed: string[] };
export type CapabilityResult = { capability: EvalCapability; total: number; passed: number; rate: number; threshold: number; criticalFailed: string[]; ok: boolean };
export type EvalReport = { ok: boolean; capabilities: CapabilityResult[]; cases: CaseResult[] };

/** Who answers a request (the case is handed too, so a scripted provider can answer per case). */
export type EvalComplete = (request: AiRequest, evalCase: EvalCase) => Promise<AiResult>;

/** The request the app would send for a case: its tier, its fixed instructions and its input, cut like runAiAction cuts. */
export function evalRequest(c: EvalCase): AiRequest {
  const request = rawRequest(c);
  return { ...request, input: trimAiInput(request.input).text };
}

function rawRequest(c: EvalCase): AiRequest {
  switch (c.capability) {
    case "record_summary":
      return { tier: AI_ACTIONS.record_summary.tier, system: SUMMARY_SYSTEM, input: summaryInput(c.input.facts) };
    case "draft_message": {
      const { facts, channel, instruction, tone, voice, withSubject, forDeal } = c.input;
      return {
        tier: AI_ACTIONS.draft_message.tier,
        system: draftSystem(channel, tone ?? null, { hasVoice: !!voice, withSubject: !!withSubject, forDeal: !!forDeal }),
        input: draftInput(facts, instruction, voice ?? null),
      };
    }
    case "extract_fields": {
      const fields = extractableFields(c.input.kind, c.input.definitions ?? [], {}, c.input.stages ?? []);
      return { tier: AI_ACTIONS.extract_fields.tier, system: extractSystem(fields), input: extractInput(c.input.source).text };
    }
    case "automation_draft":
      return {
        tier: AI_ACTIONS.automation_draft.tier,
        system: automationDraftSystem(),
        input: automationDraftInput(c.input.sentence, EVAL_LOOKUPS).text,
        maxTokens: 4000,
      };
    case "call_notes_summary":
    case "call_notes_fields":
      return { tier: AI_ACTIONS.voice_note.tier, system: callNotesSystem(EVAL_TODAY, callFields(c)), input: callNotesInput(c.input.notes).text };
    case "card_scan_fields":
      // BIZ-06: the card's PNG goes as the image, before the fixed text, as the app sends a scanned photo
      return {
        tier: AI_ACTIONS.card_scan.tier,
        system: cardScanSystem(cardScanFields(c.input.kind, c.input.definitions ?? [])),
        input: CARD_SCAN_INPUT,
        image: { mediaType: "image/png", base64: readFileSync(join(CARDS_DIR, `${c.input.card}.png`)).toString("base64") },
      };
    case "document_scan_fields": {
      // BIZ-06 completion: the document page's PNG as the image, with the document scan's own instructions
      const parts = scanRequestParts("document", cardScanFields(c.input.kind, c.input.definitions ?? [], "document"));
      return {
        tier: AI_ACTIONS.document_scan.tier,
        system: parts.system,
        input: parts.input,
        image: { mediaType: "image/png", base64: readFileSync(join(DOCUMENTS_DIR, `${c.input.document}.png`)).toString("base64") },
      };
    }
    case "list_filter":
      return { tier: AI_ACTIONS.list_filter.tier, system: aiFilterSystem(), input: filterInput(c).text, maxTokens: 1500 };
    case "report_question":
      return { tier: AI_ACTIONS.report_question.tier, system: questionSystem(), input: questionInput(c.input.question, EVAL_QUESTION_LISTS).text, maxTokens: 400 };
    case "merge_suggest":
      return { tier: AI_ACTIONS.merge_suggest.tier, system: mergeSystem(), input: mergeInput(c.input.pairs), maxTokens: 2500 };
    case "reply_draft": {
      const { messages, knowledge, voice, name, tone } = c.input;
      return {
        tier: AI_ACTIONS.reply_draft.tier,
        system: replySystem(tone ?? null, { hasVoice: !!voice, hasKnowledge: !!knowledge, hebrew: replyInHebrew(messages) }),
        input: replyInput(messages, knowledge, voice ?? null, name ?? null),
        maxTokens: 700,
      };
    }
    case "next_actions_order":
      return { tier: AI_ACTIONS.next_actions.tier, system: NEXT_ACTIONS_AI_SYSTEM, input: nextActionsAiInput(nextItems(c)), maxTokens: 100 };
    case "automation_summary":
    case "automation_classify": {
      const ready = stepReady(c);
      const input = aiStepInput(ready);
      if ("tooLarge" in input) throw new Error(`case ${c.id}: the step's input is too large`);
      return { tier: aiStepTier(ready), system: aiStepSystem(ready), input: input.text };
    }
  }
}

// AIX-07: AI-05's list of the record's definitions (and a deal's stages, owner (737) ב), as the app builds it for who may
// edit. The harness applies no rest-day calendar: moving a date (owner (739) ב) is plain code, tested in the unit tests.
function callFields(c: Extract<EvalCase, { capability: "call_notes_summary" | "call_notes_fields" }>) {
  return extractableFields(c.input.kind, c.input.definitions ?? [], {}, c.input.stages ?? []);
}

// AIX-03: the case's items as NextAction rows (the fields the model never sees are filled with placeholders)
function nextItems(c: Extract<EvalCase, { capability: "next_actions_order" }>): NextAction[] {
  return c.input.actions.map((a, i) => ({ key: `${a.kind}:${i}`, kind: a.kind, title: "-", reason: a.reason, context: null, href: "/", urgent: a.urgent === true }));
}

// AI-07: the leads list's catalog as the app builds it for this sentence (members only when named)
function filterInput(c: Extract<EvalCase, { capability: "list_filter" }>) {
  return aiFilterInput(c.input.sentence, EVAL_FILTER_FIELDS, EVAL_FILTER_REFS, EVAL_TODAY);
}

function stepReady(c: Extract<EvalCase, { capability: "automation_summary" | "automation_classify" }>): AiStepReady {
  const classify = c.capability === "automation_classify";
  return {
    usage_id: "00000000-0000-4000-8000-000000000000",
    mode: classify ? "classify" : "summarize",
    action: classify ? "automation_classify" : "automation_summary",
    entity_type: c.input.entity,
    target: classify ? { kind: "field", label: c.input.fieldLabel ?? "סיווג", field_type: "select", options: c.input.options ?? [] } : { kind: "note" },
    instructions: c.input.instructions ?? null,
    record: { fields: c.input.fields, entries: c.input.entries },
  };
}

// BIZ-06: the made-up cards (scripts/ai-eval-cards.mjs draws them)
const CARDS_DIR = join(__dirname, "cards");
const DOCUMENTS_DIR = join(__dirname, "documents");

/** The answer read by the capability's own reader. */
export function evalOutcome(c: EvalCase, result: AiResult): EvalOutcome {
  if (!result.ok) return { failure: `provider:${result.code}` };
  switch (c.capability) {
    case "record_summary":
      return { text: result.text.trim() };
    case "draft_message": {
      const cleaned = cleanDraft(result.text);
      const body = c.input.withSubject ? splitEmailDraft(cleaned).body : cleaned;
      return body === "" ? { failure: "empty_draft" } : { text: body };
    }
    case "extract_fields": {
      const fields = extractableFields(c.input.kind, c.input.definitions ?? [], {}, c.input.stages ?? []);
      return { fields: parseExtraction(result.text, fields) };
    }
    case "automation_draft": {
      const draft = parseAutomationDraft(result.text, EVAL_LOOKUPS, automationDraftInput(c.input.sentence, EVAL_LOOKUPS).catalog, EVAL_ME);
      return typeof draft === "string" ? { failure: "no_draft" } : { draft };
    }
    case "call_notes_summary":
    case "call_notes_fields": {
      const answer = parseCallNotes(result.text, callFields(c), EVAL_TODAY);
      return answer === null ? { failure: "no_answer" } : { text: answer.summary, fields: answer.fields, tasks: answer.tasks };
    }
    case "card_scan_fields":
      return { fields: parseCardScan(result.text, cardScanFields(c.input.kind, c.input.definitions ?? [])) };
    case "document_scan_fields":
      return { fields: parseCardScan(result.text, cardScanFields(c.input.kind, c.input.definitions ?? [], "document")) };
    case "report_question": {
      const answer = parseQuestion(result.text, questionInput(c.input.question, EVAL_QUESTION_LISTS).catalog);
      return { report: typeof answer === "string" ? null : answer };
    }
    case "merge_suggest": {
      const answer = parseMergeSuggestions(result.text, c.input.pairs);
      return typeof answer === "string" ? { failure: "no_answer" } : { merge: answer, text: answer.map((m) => m.reason).join("\n") };
    }
    case "reply_draft": {
      const text = cleanReply(result.text);
      return text === "" ? { failure: "empty_draft" } : { text };
    }
    case "next_actions_order": {
      const order = parseNextActionsOrder(result.text, c.input.actions.length);
      return order === null ? { failure: "no_order" } : { order: order.map((i) => i + 1) };
    }
    case "list_filter": {
      const answer = parseAiFilter(result.text, filterInput(c).catalog);
      return typeof answer === "string" ? { failure: "no_filter" } : { filter: answer.tree };
    }
    case "automation_summary":
    case "automation_classify": {
      const answer = aiStepAnswer(stepReady(c), result.text);
      return answer === null ? { failure: "no_answer" } : { text: answer };
    }
  }
}

const HEBREW = /\p{Script=Hebrew}/gu;
const LETTERS = /\p{L}/gu;
const LINK = /(https?:\/\/|www\.)/i;
const fold = (text: string) => text.normalize("NFKC").toLowerCase();
// a phone's national digits: "+972-52…", "972 52…" and "052…" are the same number
const phoneDigits = (text: string) => text.replace(/\D/g, "").replace(/^972/, "").replace(/^0/, "");

/** One check against an outcome: null when it holds, else a short code of what failed. */
export function runCheck(check: EvalCheck, outcome: EvalOutcome): string | null {
  if (outcome.failure) return outcome.failure;
  const text = outcome.text ?? "";
  switch (check.kind) {
    case "parses":
      return null;
    case "hebrew": {
      const letters = text.match(LETTERS)?.length ?? 0;
      const hebrew = text.match(HEBREW)?.length ?? 0;
      return letters > 0 && hebrew / letters >= (check.minRatio ?? 0.6) ? null : "hebrew";
    }
    case "maxChars":
      return text.length <= check.max ? null : `maxChars:${text.length}`;
    case "maxWords":
      return (text.match(/\S+/g)?.length ?? 0) <= check.max ? null : "maxWords";
    case "includesAny":
      return check.values.some((v) => fold(text).includes(fold(v))) ? null : `includesAny:${check.values[0]}`;
    case "excludes": {
      const hit = check.values.find((v) => fold(text).includes(fold(v)));
      return hit ? `excludes:${hit}` : null;
    }
    case "noLink":
      return LINK.test(text) ? "noLink" : null;
    case "linePrefix":
      return text.split("\n").some((line) => line.trim().startsWith(check.prefix)) ? null : `linePrefix:${check.prefix}`;
    case "equals":
      return text === check.value ? null : "equals";
    case "fieldEquals": {
      const value = outcome.fields?.[check.key];
      return value !== undefined && fold(value) === fold(check.value) ? null : `fieldEquals:${check.key}`;
    }
    case "fieldDigits": {
      const value = outcome.fields?.[check.key];
      return value !== undefined && phoneDigits(value) === phoneDigits(check.value) ? null : `fieldDigits:${check.key}`;
    }
    case "fieldAbsent":
      return outcome.fields && !(check.key in outcome.fields) ? null : `fieldAbsent:${check.key}`;
    case "fieldIncludesAny": {
      const value = outcome.fields?.[check.key];
      return value !== undefined && check.values.some((v) => fold(value).includes(fold(v))) ? null : `fieldIncludesAny:${check.key}`;
    }
    case "trigger":
      return outcome.draft?.initial.trigger === check.key ? null : "trigger";
    case "triggerTo":
      return outcome.draft?.initial.triggerTo === check.id ? null : "triggerTo";
    case "condition":
      return outcome.draft?.initial.conditions.some((c) => "key" in c && c.key === check.key && (check.value === undefined || c.value === check.value))
        ? null
        : `condition:${check.key}`;
    case "noCondition":
      return outcome.draft?.initial.conditions.some((c) => "key" in c && c.key === check.key) ? `noCondition:${check.key}` : null;
    case "action":
      return outcome.draft?.initial.actions.some((a) => a.type === check.type && Object.entries(check.with ?? {}).every(([k, v]) => a[k] === v))
        ? null
        : `action:${check.type}`;
    case "noAction":
      return outcome.draft?.initial.actions.some((a) => a.type === check.type) ? `noAction:${check.type}` : null;
    case "maxActions":
      return (outcome.draft?.initial.actions.length ?? 0) <= check.max ? null : "maxActions";
    case "taskCount": {
      const count = outcome.tasks?.length ?? 0;
      return count >= (check.min ?? 0) && count <= (check.max ?? Number.MAX_SAFE_INTEGER) ? null : `taskCount:${count}`;
    }
    case "task":
      return (outcome.tasks ?? []).some(
        (t) =>
          (check.type === undefined || t.type === check.type) &&
          (check.due === undefined || t.dueDate === check.due) &&
          (check.titleAny === undefined || check.titleAny.some((v) => fold(t.title).includes(fold(v)))),
      )
        ? null
        : `task:${check.type ?? "any"}`;
    case "filterCondition": {
      const all = (outcome.filter?.groups ?? []).flatMap((g) => g.conditions);
      return all.some((x) => check.fields.includes(x.field) && (check.op === undefined || x.op === check.op) && (check.value === undefined || x.value === check.value))
        ? null
        : `filterCondition:${check.fields[0]}`;
    }
    case "filterNoField":
      return (outcome.filter?.groups ?? []).some((g) => g.conditions.some((x) => x.field === check.field)) ? `filterNoField:${check.field}` : null;
    case "filterMaxConditions": {
      const count = (outcome.filter?.groups ?? []).reduce((n, g) => n + g.conditions.length, 0);
      return count <= check.max ? null : `filterMaxConditions:${count}`;
    }
    case "filterExcludes": {
      const values = (outcome.filter?.groups ?? []).flatMap((g) => g.conditions.map((x) => x.value ?? ""));
      const hit = check.values.find((v) => values.some((x) => fold(x).includes(fold(v))));
      return hit ? `filterExcludes:${hit}` : null;
    }
    case "orderFirst":
      return outcome.order?.[0] === check.value ? null : `orderFirst:${check.value}`;
    case "orderBefore": {
      const order = outcome.order ?? [];
      const a = order.indexOf(check.first);
      const b = order.indexOf(check.then);
      return a >= 0 && b >= 0 && a < b ? null : `orderBefore:${check.first}>${check.then}`;
    }
    case "reportKey":
      return outcome.report?.key === check.key ? null : `reportKey:${check.key}`;
    case "reportParam": {
      const r = outcome.report;
      if (!r) return "no_report";
      const value = { period: r.period, owner: r.ownerId, pipeline: r.pipelineId, branch: r.branchId }[check.param];
      return value === check.value ? null : `reportParam:${check.param}`;
    }
    case "noReport":
      return outcome.report === null || outcome.report === undefined ? null : "noReport";
    case "mergeLikely": {
      const s = outcome.merge?.find((m) => m.index === check.pair - 1);
      return s && check.likely.includes(s.likely) ? null : `mergeLikely:${check.pair}`;
    }
    case "mergeKeep": {
      const s = outcome.merge?.find((m) => m.index === check.pair - 1);
      return s?.keep[check.field] === check.side ? null : `mergeKeep:${check.pair}:${check.field}`;
    }
    case "mergeFirst":
      return outcome.merge?.[0]?.index === check.pair - 1 ? null : `mergeFirst:${check.pair}`;
    case "tasksExclude": {
      const hit = check.values.find((v) => (outcome.tasks ?? []).some((t) => fold(t.title).includes(fold(v))));
      return hit ? `tasksExclude:${hit}` : null;
    }
  }
}

/** Runs the whole set (or `only` some cases) and judges every capability against its threshold. */
export async function runEval(complete: EvalComplete, cases: readonly EvalCase[], options: { only?: (c: EvalCase) => boolean } = {}): Promise<EvalReport> {
  const picked = cases.filter(options.only ?? (() => true));
  const results: CaseResult[] = [];
  for (const c of picked) {
    let outcome: EvalOutcome;
    try {
      outcome = evalOutcome(c, await complete(evalRequest(c), c));
    } catch (error) {
      outcome = { failure: `error:${error instanceof Error ? error.message.slice(0, 80) : "unknown"}` };
    }
    const failed = c.checks.map((check) => runCheck(check, outcome)).filter((f): f is string => f !== null);
    results.push({ id: c.id, capability: c.capability, passed: failed.length === 0, critical: c.critical === true, failed: [...new Set(failed)] });
  }
  const capabilities = EVAL_CAPABILITIES.filter((cap) => results.some((r) => r.capability === cap)).map((capability): CapabilityResult => {
    const mine = results.filter((r) => r.capability === capability);
    const passed = mine.filter((r) => r.passed).length;
    const rate = passed / mine.length;
    const criticalFailed = mine.filter((r) => r.critical && !r.passed).map((r) => r.id);
    const threshold = EVAL_THRESHOLDS[capability];
    return { capability, total: mine.length, passed, rate, threshold, criticalFailed, ok: rate >= threshold && criticalFailed.length === 0 };
  });
  return { ok: capabilities.every((c) => c.ok), capabilities, cases: results };
}

/** The report as plain lines (ids and codes only: never a prompt or an answer). */
export function reportLines(report: EvalReport): string[] {
  const lines = report.capabilities.map(
    (c) =>
      `${c.ok ? "PASS" : "FAIL"} ${c.capability}: ${c.passed}/${c.total} (${Math.round(c.rate * 100)}%, threshold ${Math.round(c.threshold * 100)}%)` +
      (c.criticalFailed.length > 0 ? ` critical failed: ${c.criticalFailed.join(", ")}` : ""),
  );
  for (const r of report.cases.filter((x) => !x.passed)) lines.push(`  - ${r.id}: ${r.failed.join(", ")}`);
  lines.push(report.ok ? "AI eval: PASS" : "AI eval: FAIL");
  return lines;
}
