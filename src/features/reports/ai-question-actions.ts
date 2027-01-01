"use server";

import { z } from "zod";

import { runAiAction } from "@/features/ai/run-server";
import { listBranchOptions } from "@/features/branches/queries";
import { listPipelines } from "@/features/deals/queries";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";

import { AI_QUESTION_MAX, AI_QUESTION_TEXTS, parseQuestion, questionInput, questionSystem } from "./ai-question";
import { reportTexts } from "./definitions";
import { visibleReports } from "./visible-server";

const questionArg = z.string().max(AI_QUESTION_MAX * 4);

export type ReportQuestionResult = { href: string; title: string; dropped: number; trimmed: boolean };

/**
 * AI-08 (owner's answer 1141 ב): a question about the reports in free language, mapped to one of the built-in reports this
 * person may open (visibleReports, the index's own rules) and its filters. The model gets the reports' titles, descriptions
 * and filter names, the sales processes and branches the report filters offer, and staff names only for members the
 * question names; never a report's numbers or a record. Only the report's address comes back; the screen opens it, and the
 * report page runs the report with the person's own session and RLS as always. runAiAction judges AI on and open, the
 * person (a viewer is refused), the credits and the hourly limit.
 */
export async function reportQuestionAction(orgId: string, question: string): Promise<ActionResult<ReportQuestionResult>> {
  if (!validArg(questionArg, question)) return fail(INVALID_ARGS);
  const text = question.trim();
  if (text === "") return fail(AI_QUESTION_TEXTS.empty);
  if (text.length > AI_QUESTION_MAX) return fail(AI_QUESTION_TEXTS.tooLong);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (org.role === "viewer") return fail(AI_QUESTION_TEXTS.notOffered);

  const [reports, terms] = await Promise.all([visibleReports(orgId, org.role), getOrgTerms(orgId)]);
  if (reports.length === 0) return fail(AI_QUESTION_TEXTS.noReport);
  const wants = (filter: "owner" | "pipeline" | "branch") => reports.some((r) => r.filters.includes(filter));
  const [members, pipelines, branches] = await Promise.all([
    wants("owner") ? listMembers(orgId) : Promise.resolve([]),
    wants("pipeline") ? listPipelines(orgId) : Promise.resolve([]),
    wants("branch") ? listBranchOptions(orgId) : Promise.resolve([]),
  ]);
  const input = questionInput(text, {
    reports: reports.map((r) => ({ key: r.key, ...reportTexts(r, terms), filters: r.filters })),
    // the report filter's own list: active members who are not viewers
    members: members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name })),
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name })),
    branches: branches.map((b) => ({ id: b.id, name: b.name })),
    me: context.user.id,
    today: zoneDate(new Date(), org.org.timeZone),
  });
  const result = await runAiAction(orgId, "report_question", input.text, { system: questionSystem(), maxTokens: 400 });
  if (!result.ok) return fail(result.message);
  const answer = parseQuestion(result.text, input.catalog);
  if (typeof answer === "string") return fail(AI_QUESTION_TEXTS.noReport);
  const definition = reports.find((r) => r.key === answer.key);
  if (!definition) return fail(AI_QUESTION_TEXTS.noReport);
  const href = `${paths.report(orgId, answer.key)}${answer.query ? `?${answer.query}` : ""}`;
  return ok({ href, title: reportTexts(definition, terms).title, dropped: answer.dropped, trimmed: result.trimmed });
}
