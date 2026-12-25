"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, invalid, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { whatsappSettingsPath } from "./paths";
import {
  AUTOMATIC_KINDS,
  BUTTON_TEXT_INVISIBLE,
  BUTTON_TEXT_MAX,
  CLOUD_TEMPLATE_CATEGORIES,
  CLOUD_TEMPLATE_LANGUAGES,
  MARKETING_OPTOUT_EXAMPLE,
  marketingEnvelopeProblem,
  PUNCH_CARD_KINDS,
  TEMPLATE_BODY_MAX,
  TEMPLATE_NAME,
  templateVariables,
} from "./templates";

const templateSchema = z
  .object({
  name: z.string().trim().regex(TEMPLATE_NAME, "שם התבנית: אותיות באנגלית קטנות, ספרות וקו תחתון בלבד (עד 100)."),
  language: z.enum(CLOUD_TEMPLATE_LANGUAGES),
  category: z.enum(CLOUD_TEMPLATE_CATEGORIES),
  body: z
    .string()
    .trim()
    .min(1, "כתבו את גוף ההודעה.")
    .max(TEMPLATE_BODY_MAX, `עד ${TEMPLATE_BODY_MAX} תווים.`)
    .refine((body) => templateVariables(body) >= 0, "המשתנים צריכים להיות ממוספרים ברצף: {{1}}, {{2}} וכן הלאה, עד 20."),
  // owner (884) ב: one URL button with the customer's change or cancel link (meeting messages; the guard judges it again)
  meeting_link_button: z.preprocess((v) => v === "on" || v === "true", z.boolean()),
  button_text: z.preprocess((v) => (typeof v === "string" ? v.trim() : ""), z.string().max(BUTTON_TEXT_MAX, `עד ${BUTTON_TEXT_MAX} תווים.`)),
  })
  .superRefine((value, ctx) => {
    if (!value.meeting_link_button) return;
    if (value.category !== "utility") ctx.addIssue({ code: "custom", path: ["meeting_link_button"], message: "כפתור הקישור לפגישה מתאים רק לתבנית שירות." });
    if (value.button_text === "") ctx.addIssue({ code: "custom", path: ["button_text"], message: "כתבו את הטקסט של הכפתור." });
    // = the guard's app.signup_invisible_class(): no control, bidi, zero-width or other invisible character
    if (BUTTON_TEXT_INVISIBLE.test(value.button_text)) {
      ctx.addIssue({ code: "custom", path: ["button_text"], message: "הסירו מהטקסט של הכפתור תווים נסתרים או תווי כיוון." });
    }
  })
  // Israel's spam law: a marketing template begins with "פרסומת" and carries an opt-out line (the database judges it again)
  .superRefine((value, ctx) => {
    if (value.category !== "marketing") return;
    const problem = marketingEnvelopeProblem(value.body);
    if (problem === "prefix") ctx.addIssue({ code: "custom", path: ["body"], message: "תבנית שיווקית מתחילה במילה \"פרסומת\"." });
    if (problem === "optout") {
      ctx.addIssue({ code: "custom", path: ["body"], message: `בתבנית שיווקית צריכה להיות שורת הסרה, למשל: ${MARKETING_OPTOUT_EXAMPLE}.` });
    }
  });

/**
 * WA-04 (owner (762) א): owners and admins add, change, remove and submit the business's WhatsApp templates, with their own
 * session (RLS, the column grants and app.whatsapp_cloud_templates_guard decide; only a draft or a rejected template
 * changes). Submitting goes through public.whatsapp_template_submit; the status is the server's.
 */
export async function saveCloudTemplateAction(orgId: string, templateId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = templateId ? await actionContext(orgId, templateId) : await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = templateSchema.safeParse(pick(formData, ["name", "language", "category", "body", "meeting_link_button", "button_text"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { supabase } = context;
  const row = { ...parsed.data, button_text: parsed.data.meeting_link_button ? parsed.data.button_text : null };
  if (templateId) {
    const { data, error } = await supabase
      .from("whatsapp_cloud_templates")
      .update(row)
      .eq("organization_id", orgId)
      .eq("id", templateId)
      .select("id");
    if (error) return fail(dbErrorMessage(error));
    if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  } else {
    const { error } = await supabase.from("whatsapp_cloud_templates").insert({ organization_id: orgId, ...row });
    if (error) return fail(error.code === "23505" ? "כבר יש תבנית בשם הזה ובשפה הזו." : dbErrorMessage(error));
  }
  revalidatePath(whatsappSettingsPath(orgId));
  return { ok: true, message: templateId ? "התבנית נשמרה." : "התבנית נוספה כטיוטה." };
}

export async function deleteCloudTemplateAction(orgId: string, templateId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("whatsapp_cloud_templates").delete().eq("organization_id", orgId).eq("id", templateId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(whatsappSettingsPath(orgId));
  return { ok: true, message: "התבנית נמחקה." };
}

export async function submitCloudTemplateAction(orgId: string, templateId: string): Promise<ActionResult> {
  if (!validArg(z.string(), templateId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("whatsapp_template_submit", { p_org: orgId, p_template: templateId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(whatsappSettingsPath(orgId));
  const status = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).status : null;
  if (status === "approved") return { ok: true, message: "התבנית אושרה ואפשר לשלוח אותה." };
  if (status === "rejected") return { ok: true, message: "WhatsApp דחתה את התבנית. אפשר לתקן אותה ולשלוח שוב." };
  return { ok: true, message: "התבנית נשלחה לאישור של WhatsApp." };
}

/**
 * PKG-03 (owner (773) ג): owners and admins mark a utility template with 3 variables as the business's punch card notice of a
 * kind, or clear the mark, with their own session (the update policy, the column grant and the guard decide; one per kind
 * and language). The automatic notice goes on WhatsApp only once the marked template is approved.
 */
export async function setCloudTemplatePunchCardAction(orgId: string, templateId: string, kind: string): Promise<ActionResult> {
  if (!validArg(z.string(), templateId) || !validArg(z.enum(["", ...PUNCH_CARD_KINDS]), kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("whatsapp_cloud_templates")
    .update({ punch_card_kind: kind === "" ? null : kind })
    .eq("organization_id", orgId)
    .eq("id", templateId)
    .select("id");
  if (error) return fail(error.code === "23505" ? "כבר יש תבנית לכרטיסייה מהסוג הזה ובשפה הזו. הסירו את הסימון ממנה קודם." : dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(whatsappSettingsPath(orgId));
  return { ok: true, message: kind === "" ? "הסימון הוסר." : "התבנית סומנה להודעות הכרטיסייה." };
}

/**
 * (821) א: owners and admins mark a utility template with 3 variables as the business's automatic WhatsApp of a kind (meeting
 * confirmation and reminders, collection reminder), or clear the mark, with their own session (the update policy, the column
 * grant and the guard decide; one per kind and language). The automatic message goes on WhatsApp only once the template is
 * approved, and only to a customer who prefers WhatsApp.
 */
export async function setCloudTemplateAutomaticAction(orgId: string, templateId: string, kind: string): Promise<ActionResult> {
  if (!validArg(z.string(), templateId) || !validArg(z.enum(["", ...AUTOMATIC_KINDS]), kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("whatsapp_cloud_templates")
    .update({ automatic_kind: kind === "" ? null : kind })
    .eq("organization_id", orgId)
    .eq("id", templateId)
    .select("id");
  if (error) return fail(error.code === "23505" ? "כבר יש תבנית להודעה האוטומטית הזו ובשפה הזו. הסירו את הסימון ממנה קודם." : dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(whatsappSettingsPath(orgId));
  return { ok: true, message: kind === "" ? "הסימון הוסר." : "התבנית סומנה להודעה האוטומטית." };
}
