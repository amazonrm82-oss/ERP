"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

import { aiSettingsPath } from "./paths";
import { getAiAvailability } from "./queries";
import { AI_TEXTS, aiNotYetText } from "./texts";
import { cleanKnowledgeText } from "./knowledge";
import { cleanToneNote, isAiTone } from "./tone";

/**
 * AI-01: switches AI on or off for the business, with the person's own session. The table's policies decide: owners and
 * admins only, and switching on only in a writable business. One row per business (insert when none, else update;
 * never PostgREST upsert, whose DO UPDATE names organization_id).
 */
export async function setAiEnabledAction(orgId: string, on: boolean, _prev: FormState, _formData: FormData): Promise<FormState> {
  void _prev;
  void _formData;
  if (!validArg(booleanArg, on)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { supabase } = context;

  const update = async () => supabase.from("ai_settings").update({ enabled: on }).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && (result.data?.length ?? 0) === 0) {
    const inserted = await supabase.from("ai_settings").insert({ organization_id: orgId, enabled: on }).select("id");
    if (inserted.error?.code === "23505") result = await update();
    else result = inserted;
  }
  if (result.error) {
    if (result.error.code === "42501") return fail(on ? AI_TEXTS.readOnlyOrAdmins : AI_TEXTS.adminsOnly);
    // (714) ב: switching on waits for the AI subprocessor entry
    if (result.error.hint === "ai:not_yet") return fail(aiNotYetText(await getAiAvailability().then((a) => a.opensOn, () => null)));
    return fail(dbErrorMessage(result.error, AI_TEXTS.failed));
  }
  if ((result.data?.length ?? 0) === 0) return fail(on ? AI_TEXTS.readOnlyOrAdmins : AI_TEXTS.adminsOnly);
  revalidatePath(aiSettingsPath(orgId));
  return { ok: true, message: on ? AI_TEXTS.turnedOn : AI_TEXTS.turnedOff };
}

/**
 * AI-04 (owner's answer (698) ג): the tone of AI message drafts, a closed list ("" = none), and the business's own voice,
 * a free description of up to 300 characters ("" = none) added to every draft. Owners and admins only, through the column
 * grants and the table's policies; one row per business as above.
 */
export async function setAiToneAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  void _prev;
  const raw = formData.get("tone");
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value !== "" && !isAiTone(value)) return fail(INVALID_ARGS);
  const tone = value === "" ? null : value;
  const rawNote = formData.get("tone_note");
  const toneNote = cleanToneNote(typeof rawNote === "string" ? rawNote : "");
  if (toneNote === false) return fail(AI_TEXTS.toneNoteInvalid);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { supabase } = context;

  const update = async () => supabase.from("ai_settings").update({ tone, tone_note: toneNote }).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && (result.data?.length ?? 0) === 0) {
    const inserted = await supabase.from("ai_settings").insert({ organization_id: orgId, tone, tone_note: toneNote }).select("id");
    if (inserted.error?.code === "23505") result = await update();
    else result = inserted;
  }
  if (result.error) {
    if (result.error.code === "42501") return fail(AI_TEXTS.toneAdminsOnly);
    return fail(dbErrorMessage(result.error, AI_TEXTS.failed));
  }
  if ((result.data?.length ?? 0) === 0) return fail(AI_TEXTS.toneAdminsOnly);
  revalidatePath(aiSettingsPath(orgId));
  return { ok: true, message: AI_TEXTS.toneSaved };
}

/**
 * AIX-05 (owner's answer 1141 ב): the business's own knowledge for AI reply drafts (hours, services, common questions), up to
 * 2,000 characters ("" = none), cleaned of control and bidi characters. Owners and admins only, through the column grant and
 * the table's policies; one row per business as above.
 */
export async function setAiKnowledgeAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  void _prev;
  const raw = formData.get("knowledge_text");
  const knowledge = cleanKnowledgeText(typeof raw === "string" ? raw : "");
  if (knowledge === false) return fail(AI_TEXTS.knowledgeInvalid);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { supabase } = context;

  const update = async () => supabase.from("ai_settings").update({ knowledge_text: knowledge }).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && (result.data?.length ?? 0) === 0) {
    const inserted = await supabase.from("ai_settings").insert({ organization_id: orgId, knowledge_text: knowledge }).select("id");
    if (inserted.error?.code === "23505") result = await update();
    else result = inserted;
  }
  if (result.error) {
    if (result.error.code === "42501") return fail(AI_TEXTS.knowledgeAdminsOnly);
    return fail(dbErrorMessage(result.error, AI_TEXTS.failed));
  }
  if ((result.data?.length ?? 0) === 0) return fail(AI_TEXTS.knowledgeAdminsOnly);
  revalidatePath(aiSettingsPath(orgId));
  return { ok: true, message: AI_TEXTS.knowledgeSaved };
}
