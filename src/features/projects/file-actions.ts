"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { ALLOWED_TYPES, FILE_MAX_BYTES, FILES_BUCKET, uploadProblemMessage } from "@/features/files/types";

import { projectPath } from "./paths";

// PRJ-02, owner (936) ב: a project's own files, through the one upload path with the person's own session (a files row
// with project_id, the object straight to Storage, then confirm_file_upload). The database decides: whoever writes in the
// business and reads the project adds one, in a writable business whose plan holds `projects`; the uploader or an admin
// removes one.

const fileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  size: z.number().int().min(1).max(FILE_MAX_BYTES),
  type: z.string().refine((t) => t in ALLOWED_TYPES),
});

/** Step 1: the row (the database sets the path and checks the rights, the plan and its storage). */
export async function prepareProjectFileAction(
  orgId: string,
  projectId: string,
  file: { name: string; size: number; type: string },
): Promise<{ ok: true; id: string; path: string } | { ok: false; message: string }> {
  const parsed = fileSchema.safeParse(file);
  if (!parsed.success) {
    if (typeof file?.size === "number" && file.size > FILE_MAX_BYTES) return fail(`הקובץ ${file.name} גדול מ-25 MB.`);
    return fail(`אי אפשר להעלות את סוג הקובץ של ${typeof file?.name === "string" ? file.name : "הקובץ"}. אפשר: PDF, תמונות, Word, Excel, PowerPoint, טקסט, CSV, ZIP, שמע ווידאו.`);
  }
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("files")
    .insert({ organization_id: orgId, project_id: projectId, name: parsed.data.name, mime_type: parsed.data.type, size_bytes: parsed.data.size })
    .select("id, storage_path")
    .single();
  if (error) return fail(error.code === "42501" ? "אין לכם הרשאה לצרף קבצים לפרויקט הזה." : dbErrorMessage(error, "לא הצלחנו להתחיל את ההעלאה."));
  return { ok: true, id: data.id, path: data.storage_path };
}

/** Step 2: the upload is done (or failed, and the row goes away); the database reads what Storage really holds. */
export async function finishProjectFileAction(orgId: string, projectId: string, fileId: string, uploaded: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, uploaded)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId, fileId);
  if (!context.ok) return context;
  if (!uploaded) {
    await context.supabase.from("files").delete().eq("organization_id", orgId).eq("id", fileId).eq("project_id", projectId);
    revalidatePath(projectPath(orgId, projectId));
    return ok();
  }
  const { data: verdict, error } = await context.supabase.rpc("confirm_file_upload", { p_org: orgId, p_file: fileId });
  // not answered: the row keeps waiting (hidden); pg_cron crm-file-confirm checks it within minutes
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לסיים את ההעלאה. נסו שוב."));
  const answer = (verdict ?? {}) as { ok?: boolean; reason?: string };
  if (answer.ok !== true) {
    const { data: file, error: readError } = await context.supabase.from("files").select("storage_path").eq("organization_id", orgId).eq("id", fileId).maybeSingle();
    // a failed read leaves the row waiting (hidden); the refusal is still answered
    if (!readError && file) await context.supabase.storage.from(FILES_BUCKET).remove([file.storage_path]);
    await context.supabase.from("files").delete().eq("organization_id", orgId).eq("id", fileId).eq("project_id", projectId);
    revalidatePath(projectPath(orgId, projectId));
    return fail(uploadProblemMessage(answer.reason));
  }
  revalidatePath(projectPath(orgId, projectId));
  return ok();
}

/** Removes a project's file: the object first (its policy needs the row), then the row. */
export async function deleteProjectFileAction(orgId: string, projectId: string, fileId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, projectId, fileId);
  if (!context.ok) return context;
  const { data: file, error: fileError } = await context.supabase
    .from("files")
    .select("storage_path")
    .eq("organization_id", orgId)
    .eq("id", fileId)
    .eq("project_id", projectId)
    .maybeSingle();
  if (fileError) return fail(dbErrorMessage(fileError));
  if (!file) return fail(NOT_FOUND_OR_FORBIDDEN);
  const { data: removed, error: storageError } = await context.supabase.storage.from(FILES_BUCKET).remove([file.storage_path]);
  if (storageError) return fail("לא הצלחנו למחוק את הקובץ. נסו שוב.");
  const { data, error } = await context.supabase.from("files").delete().eq("organization_id", orgId).eq("id", fileId).eq("project_id", projectId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק."));
  if (data.length === 0) return fail(removed?.length ? "לא הצלחנו למחוק." : "רק מי שהעלה את הקובץ או מנהל מערכת יכולים למחוק אותו.");
  revalidatePath(projectPath(orgId, projectId));
  return ok();
}
