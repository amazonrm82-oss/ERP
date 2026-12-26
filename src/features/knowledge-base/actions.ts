"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { kbArticlePath, knowledgeBasePath } from "./paths";
import { KB_ARTICLE_FIELDS, kbArticleSchema, kbCategorySchema } from "./schema";

// TKT-04: the internal knowledge base, written with the user's session (RLS: owners, admins and managers of a writable
// business; adding an article needs the `knowledge_base` key).

const CANNOT_WRITE = "את מאגר הידע כותבים בעלים, מנהלי מערכת ומנהלים.";

function refresh(orgId: string, articleId?: string) {
  revalidatePath(knowledgeBasePath(orgId));
  if (articleId) revalidatePath(kbArticlePath(orgId, articleId));
}

export async function createKbArticleAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = kbArticleSchema.safeParse(pick(formData, KB_ARTICLE_FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase.from("kb_articles").insert({ organization_id: orgId, ...parsed.data }).select("id").single();
  if (error) return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  refresh(orgId);
  redirect(kbArticlePath(orgId, data.id));
}

export async function updateKbArticleAction(orgId: string, articleId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, articleId);
  if (!context.ok) return context;
  const parsed = kbArticleSchema.safeParse(pick(formData, KB_ARTICLE_FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase.from("kb_articles").update(parsed.data).eq("organization_id", orgId).eq("id", articleId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId, articleId);
  redirect(kbArticlePath(orgId, articleId));
}

export async function deleteKbArticleAction(orgId: string, articleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, articleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("kb_articles").delete().eq("organization_id", orgId).eq("id", articleId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId);
  redirect(knowledgeBasePath(orgId));
}

export async function addKbCategoryAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = kbCategorySchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { error } = await context.supabase.from("kb_categories").insert({ organization_id: orgId, name: parsed.data.name, position: 100 });
  if (error) {
    if (error.code === "23505") return fail("כבר יש קטגוריה בשם הזה.", { values: formValues(formData) });
    return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error), { values: formValues(formData) });
  }
  refresh(orgId);
  return ok(undefined, "הקטגוריה נוספה.");
}

export async function setKbCategoryActiveAction(orgId: string, categoryId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("kb_categories").update({ is_active: active }).eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId);
  return ok();
}

export async function deleteKbCategoryAction(orgId: string, categoryId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("kb_categories").delete().eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId);
  return ok();
}
