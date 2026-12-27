"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { SearchPickerResult } from "@/components/ui/search-picker";
import { pickerQuery } from "@/components/ui/search-picker-logic";
import { websiteDomain } from "@/features/company-domain/domains";
import { isGender, type Gender } from "@/features/gender/gender";
import { getOrgModules } from "@/features/modules/queries";
import { shareSearchHits, subjectFromPick, type SearchRecordsAnswer } from "@/features/share/records";
import { getOrgTerms } from "@/features/terminology/queries";
import { firstNameOf } from "@/features/whatsapp/templates";
import { INVALID_ARGS, optionalTextArg, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import { pick } from "@/lib/validation";

import { ENGLISH_SYSTEM_TEMPLATES } from "./customer-language";
import { emailBlocksText, parseEmailBlocks, type EmailBlock } from "./email-blocks";
import { messageTemplatesPath } from "./paths";
import { messageTemplateSchema, type MessageTemplateInput } from "./schema";
import { editedTemplateProblemText } from "./service-rule";

// MSG-02: owners and admins of a writable business manage the list; RLS refuses everyone else (0 rows / 42501).

const DUPLICATE_NAME = "כבר יש תבנית בשם הזה.";
const FIELDS = ["name", "channel", "message_type", "subject", "body", "locale", "is_active"] as const;

/** Owner (90) ג: a service template that will not be sent is still saved; the answer says why (null when it may be sent). */
async function sendProblem(orgId: string, input: MessageTemplateInput, noticeKind: string | null = null): Promise<string | null> {
  // owners (97), (104): the business's own domain is allowed; a failed read judges without it (the stricter answer)
  // owner (111) ב: and its email from the business details; a failed read judges without it
  const supabase = await createClient();
  const [org, details] = await Promise.all([
    supabase.from("organizations").select("website").eq("id", orgId).maybeSingle(),
    supabase.from("org_document_settings").select("email").eq("organization_id", orgId).maybeSingle(),
  ]);
  const website = org.error ? null : (org.data?.website ?? null);
  const businessEmail = details.error ? null : (details.data?.email ?? null);
  // SGN-03 delta review D1: a system template is judged with its own mark (read back by the update)
  return editedTemplateProblemText(
    { channel: input.channel, messageType: input.message_type, subject: input.subject, body: input.body },
    noticeKind,
    { ownDomain: websiteDomain(website), businessEmail },
  );
}

const BLOCKS_INVALID = "הבלוקים לא תקינים. בדקו שלכל כותרת, טקסט וכפתור יש תוכן, ושהקישור של כל כפתור מתחיל ב-https:// ואין בו שדות.";

/**
 * CMP-05: the template's fields, and its blocks for a marketing email template (the body is then the blocks' text, built
 * here again so a changed hidden body never wins); any other template saves with no blocks.
 */
function parse(formData: FormData) {
  const raw = pick(formData, [...FIELDS]);
  const blocksField = formData.get("email_blocks");
  let blocks: EmailBlock[] | null = null;
  if (typeof blocksField === "string" && blocksField !== "" && raw.channel === "email" && raw.message_type === "marketing") {
    let value: unknown = null;
    try {
      value = JSON.parse(blocksField);
    } catch {
      value = null;
    }
    blocks = parseEmailBlocks(value);
    if (!blocks) return { success: false as const, blocksInvalid: true as const };
    raw.body = emailBlocksText(blocks);
  }
  const parsed = messageTemplateSchema.safeParse(raw);
  if (!parsed.success) return parsed;
  return { success: true as const, data: { ...parsed.data, email_blocks: blocks } };
}

export async function addMessageTemplateAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = parse(formData);
  if (!parsed.success) return "blocksInvalid" in parsed ? fail(BLOCKS_INVALID, { values: formValues(formData) }) : invalid(parsed.error, formData);
  const { error } = await context.supabase.from("message_templates").insert({ organization_id: orgId, ...parsed.data });
  if (error) {
    return fail(error.code === "23505" ? DUPLICATE_NAME : dbErrorMessage(error, "לא הצלחנו להוסיף את התבנית. נסו שוב."), {
      values: formValues(formData),
    });
  }
  revalidatePath(messageTemplatesPath(orgId));
  const problem = await sendProblem(orgId, parsed.data);
  return problem ? { ok: true, message: `התבנית נשמרה. ${problem}` } : ok();
}

export async function updateMessageTemplateAction(orgId: string, templateId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const parsed = parse(formData);
  if (!parsed.success) return "blocksInvalid" in parsed ? fail(BLOCKS_INVALID, { values: formValues(formData) }) : invalid(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("message_templates")
    .update(parsed.data)
    .eq("organization_id", orgId)
    .eq("id", templateId)
    .select("id, notice_kind");
  if (error) {
    return fail(error.code === "23505" ? DUPLICATE_NAME : dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  }
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(messageTemplatesPath(orgId));
  const problem = await sendProblem(orgId, parsed.data, data[0]?.notice_kind ?? null);
  return { ok: true, message: problem ? `התבנית נשמרה. ${problem}` : "התבנית נשמרה." };
}

export async function deleteMessageTemplateAction(orgId: string, templateId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("message_templates").delete().eq("organization_id", orgId).eq("id", templateId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(messageTemplatesPath(orgId));
  return ok();
}

const englishTemplateArg = z.object({ noticeKind: z.string().max(40), channel: z.enum(["email", "sms", "whatsapp"]) });

/**
 * Review of HEB-07, item 1: put back the English DRAFT counterpart of a Hebrew system template
 * (public.english_template_restore, owners and admins of a writable business; the database judges everything).
 */
export async function restoreEnglishTemplateAction(orgId: string, noticeKind: string, channel: string): Promise<ActionResult> {
  if (!validArg(englishTemplateArg, { noticeKind, channel })) return fail(INVALID_ARGS);
  if (!ENGLISH_SYSTEM_TEMPLATES.some((e) => e.noticeKind === noticeKind && e.channel === channel)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("english_template_restore", { p_org: orgId, p_kind: noticeKind, p_channel: channel });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את התבנית באנגלית. נסו שוב."));
  revalidatePath(messageTemplatesPath(orgId));
  return ok();
}

const SEARCH_FAILED = "החיפוש נכשל. נסו שוב.";

/**
 * The record picker of the preview: the global search (public.search_records, security invoker: RLS decides what is
 * found) with the user's session, leads and contacts only (messages go to them), a switched-off module left out.
 */
export async function searchPreviewRecordsAction(orgId: string, query: string): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase.rpc("search_records", {
    p_org: orgId,
    p_query: term,
    p_limit: 6,
  });
  if (error) return { error: SEARCH_FAILED };
  const [modules, terms] = await Promise.all([getOrgModules(orgId), getOrgTerms(orgId)]);
  const hits = shareSearchHits(data as SearchRecordsAnswer, modules, terms).filter(
    (hit) => hit.id.startsWith("lead:") || hit.id.startsWith("contact:"),
  );
  return { hits };
}

export type PreviewPerson = {
  firstName: string | null;
  fullName: string | null;
  gender: Gender | null;
  // HEB-07 (679) א: the person's language (CON-10 preferred_locale, 'en' or not)
  preferredLocale: string | null;
};

/** The picked record's names and gender for the preview, read with the user's session (a record the user cannot read is not found). */
export async function previewPersonAction(orgId: string, picked: string): Promise<ActionResult<PreviewPerson>> {
  const subject = subjectFromPick(picked);
  if (!subject || (subject.kind !== "lead" && subject.kind !== "contact")) return fail(NOT_FOUND);
  const context = await actionContext(orgId, subject.id);
  if (!context.ok) return context;
  if (subject.kind === "lead") {
    const { data, error } = await context.supabase
      .from("leads")
      .select("full_name, gender, preferred_locale")
      .eq("organization_id", orgId)
      .eq("id", subject.id)
      .maybeSingle();
    if (error) return fail(dbErrorMessage(error));
    if (!data) return fail(NOT_FOUND);
    return ok({
      firstName: firstNameOf(data.full_name),
      fullName: data.full_name,
      gender: isGender(data.gender) ? data.gender : null,
      preferredLocale: data.preferred_locale,
    });
  }
  const { data, error } = await context.supabase
    .from("contacts")
    .select("first_name, full_name, gender, preferred_locale")
    .eq("organization_id", orgId)
    .eq("id", subject.id)
    .maybeSingle();
  if (error) return fail(dbErrorMessage(error));
  if (!data) return fail(NOT_FOUND);
  return ok({
    firstName: data.first_name?.trim() || firstNameOf(data.full_name),
    fullName: data.full_name,
    gender: isGender(data.gender) ? data.gender : null,
    preferredLocale: data.preferred_locale,
  });
}
