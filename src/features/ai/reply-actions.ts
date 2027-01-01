"use server";

import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { errorCode } from "@/lib/db-read";
import { NOT_FOUND } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { logRecordView } from "@/features/record-views/log-server";
import { getOrgContext } from "@/features/shell/queries";

import { voiceText } from "./draft-ai";
import { AI_REPLY_MESSAGES_MAX, AI_REPLY_TEXTS, cleanReply, hasInboundText, knowledgeText, replyInHebrew, replyInput, replySystem, type ReplyMessage } from "./reply-ai";
import { runAiAction } from "./run-server";
import { AI_TONES, isAiTone } from "./tone";

export type AiReplyAnswer = { text: string; noKnowledge: boolean; trimmed: boolean; cut: boolean };

const kindArg = z.enum(["lead", "contact"]);
const optionsArg = z.object({ tone: z.enum([...AI_TONES, "none"]).optional() }).strict();

/**
 * AIX-05 (owner's answer 1141 ב): a DRAFT reply to the customer's latest WhatsApp messages of a lead or contact. Everything is
 * read with the person's own session, so RLS decides: the record (the first word of its name only), its newest WhatsApp messages
 * (whatsapp_messages_select, the record's read rule) and the business's AI settings (tone, voice, knowledge). No note,
 * task or other record field goes to the model, so a private note can never reach a draft. The answer is only a draft:
 * the window puts it into its text box and the person sends it through the existing path; nothing is sent or saved here.
 * runAiAction judges AI on and open, the person (a viewer is refused a credit), the month's credits and the hourly limit.
 */
export async function replyDraftAction(orgId: string, kind: string, recordId: string, options: { tone?: string } = {}): Promise<ActionResult<AiReplyAnswer>> {
  if (!validArg(kindArg, kind) || !validArg(optionsArg, options)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (!org.canWrite || org.role === "viewer") return fail(AI_REPLY_TEXTS.notOffered);
  const { supabase } = context;

  const record =
    kind === "lead"
      ? await supabase.from("leads").select("id, full_name").eq("organization_id", orgId).eq("id", recordId).is("deleted_at", null).maybeSingle()
      : await supabase.from("contacts").select("id, full_name").eq("organization_id", orgId).eq("id", recordId).is("deleted_at", null).maybeSingle();
  if (record.error) return fail(AI_REPLY_TEXTS.notOffered);
  if (!record.data) return fail(NOT_FOUND);

  const [messages, settings] = await Promise.all([
    supabase
      .from("whatsapp_messages")
      .select("direction, message_type, body, occurred_at")
      .eq("organization_id", orgId)
      .eq(kind === "lead" ? "lead_id" : "contact_id", recordId)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(AI_REPLY_MESSAGES_MAX),
    supabase.from("ai_settings").select("tone, tone_note, knowledge_text").eq("organization_id", orgId).maybeSingle(),
  ]);
  if (messages.error) return fail(AI_REPLY_TEXTS.notOffered);
  const conversation: ReplyMessage[] = (messages.data ?? [])
    .filter((m) => typeof m.body === "string" && m.body.trim() !== "" && (m.direction === "inbound" || m.direction === "outbound"))
    .map((m) => ({ direction: m.direction as ReplyMessage["direction"], text: m.body as string, at: m.occurred_at }));
  if (!hasInboundText(conversation)) return fail(AI_REPLY_TEXTS.noInbound);

  // PRV-05: the record's messages were read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  if (settings.error) await serverLog("warn", "ai.reply_settings_read_failed", { org_id: orgId, code: errorCode(settings.error) });
  const row = settings.error ? null : settings.data;
  const businessTone = isAiTone(row?.tone) ? row.tone : null;
  const tone = options.tone === undefined ? businessTone : isAiTone(options.tone) ? options.tone : null;
  const voice = typeof row?.tone_note === "string" ? voiceText(row.tone_note) : "";
  const knowledge = typeof row?.knowledge_text === "string" ? knowledgeText(row.knowledge_text) : "";
  // the first word of the name only, for the greeting
  const name = record.data.full_name?.trim().split(/\s+/)[0] || null;

  const system = replySystem(tone, { hasVoice: voice !== "", hasKnowledge: knowledge !== "", hebrew: replyInHebrew(conversation) });
  const result = await runAiAction(orgId, "reply_draft", replyInput(conversation, knowledge || null, voice || null, name), { system, maxTokens: 700 });
  if (!result.ok) return fail(result.message);
  const text = cleanReply(result.text);
  if (text === "") return fail(AI_REPLY_TEXTS.empty);
  return ok({ text, noKnowledge: knowledge === "", trimmed: result.trimmed, cut: result.cut });
}
