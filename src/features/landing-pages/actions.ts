"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";
import { isOrgLogoPath, LOGOS_BUCKET } from "@/features/branding/logo";

import { landingPageEditPath, landingPagesSettingsPath } from "./paths";
import { blocksFromForm, landingPageSchema, newLandingPageSchema } from "./schema";
import { landingTemplate } from "./templates";

/**
 * CMP-06: a new landing page from a template, with the template's DRAFT wording, switched off (owners and admins; the
 * database decides, with the plan's key and quota; its form is made in the database). Then the editor opens.
 */
export async function createLandingPageAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = newLandingPageSchema.safeParse(pick(formData, ["name", "template"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const draft = landingTemplate(parsed.data.template).draft;
  const { data, error } = await context.supabase
    .from("landing_pages")
    .insert({
      organization_id: orgId,
      name: parsed.data.name,
      template: parsed.data.template,
      is_active: false,
      headline: draft.headline,
      subheadline: draft.subheadline,
      blocks: draft.blocks as unknown as Json,
      button_label: draft.buttonLabel,
      thanks_text: draft.thanks,
    })
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו ליצור את הדף. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(landingPagesSettingsPath(orgId));
  redirect(landingPageEditPath(orgId, data[0].id));
}

/** CMP-06: saves a landing page's texts and settings (owners and admins; the database checks every rule again). */
export async function saveLandingPageAction(orgId: string, pageId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) return context;
  const parsed = landingPageSchema.safeParse({
    ...pick(formData, ["name", "template", "headline", "subheadline", "button_label", "thanks_text", "assign_mode", "owner_id", "team_id"]),
    show_phone: formData.get("show_phone") === "on",
    show_whatsapp: formData.get("show_whatsapp") === "on",
    show_form: formData.get("show_form") === "on",
    is_active: formData.get("is_active") === "on",
  });
  if (!parsed.success) return invalid(parsed.error, formData);
  const blocks = blocksFromForm(formData);
  if (!blocks.ok) return fail(blocks.message, { values: formValues(formData) });
  // who gets the leads: the site widget's choice (assign_mode, a fixed member, a team), kept on the page's form by the database
  const values = { ...parsed.data, blocks: blocks.blocks as unknown as Json };
  const { data, error } = await context.supabase.from("landing_pages").update(values).eq("organization_id", orgId).eq("id", pageId).select("id");
  if (error) return fail(dbErrorMessage(error), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(landingPagesSettingsPath(orgId));
  revalidatePath(landingPageEditPath(orgId, pageId));
  return { ok: true, message: "הדף נשמר." };
}

/** Removes a landing page: its link answers "not found" and its form goes with it (leads that came in stay). */
export async function deleteLandingPageAction(orgId: string, pageId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("landing_pages").delete().eq("organization_id", orgId).eq("id", pageId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(landingPagesSettingsPath(orgId));
  redirect(landingPagesSettingsPath(orgId));
}

/**
 * (1157) א: a new secret link for the page (owners and admins of a writable business; the database makes the token, the old
 * link answers "not found" at once, and the audit entry holds no token).
 */
export async function newLandingPageLinkAction(orgId: string, pageId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("landing_page_link_create", { p_org: orgId, p_page: pageId });
  if (error) {
    if (error.code === "42501") return fail("רק בעלים ומנהלי מערכת יוצרים קישור חדש לדף נחיתה.");
    if (error.code === "P0002") return fail(NOT_FOUND_OR_FORBIDDEN);
    return fail(dbErrorMessage(error, "לא הצלחנו ליצור קישור חדש. נסו שוב."));
  }
  if (typeof data !== "string") return fail("לא הצלחנו ליצור קישור חדש. נסו שוב.");
  revalidatePath(landingPagesSettingsPath(orgId));
  revalidatePath(landingPageEditPath(orgId, pageId));
  return ok();
}

/**
 * (1156) ב: the image the browser just uploaded to the business's folder of org-logos (the logo's path) becomes the page's
 * image; the database checks the object again. The old one is removed with the admin's own rights (best effort; the nightly
 * cleanup takes what is left, never an image still in use).
 */
export async function setLandingImageAction(orgId: string, pageId: string, path: string | null): Promise<ActionResult> {
  const context = await actionContext(orgId, pageId);
  if (!context.ok) return context;
  if (path !== null && !isOrgLogoPath(path, orgId)) return fail(INVALID_ARGS);
  const { supabase } = context;
  const { data: before, error: readError } = await supabase.from("landing_pages").select("image_path").eq("organization_id", orgId).eq("id", pageId).maybeSingle();
  if (readError) return fail(dbErrorMessage(readError));
  const { data, error } = await supabase.from("landing_pages").update({ image_path: path }).eq("organization_id", orgId).eq("id", pageId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את התמונה. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  const old = before?.image_path;
  if (old && old !== path && isOrgLogoPath(old, orgId)) {
    // never an image the logo or another page still uses
    const [{ data: logo }, { data: others }] = await Promise.all([
      supabase.from("organizations").select("id").eq("id", orgId).eq("logo_path", old).maybeSingle(),
      supabase.from("landing_pages").select("id").eq("organization_id", orgId).eq("image_path", old).limit(1),
    ]);
    if (!logo && (others ?? []).length === 0) await supabase.storage.from(LOGOS_BUCKET).remove([old]);
  }
  revalidatePath(landingPageEditPath(orgId, pageId));
  return ok();
}
