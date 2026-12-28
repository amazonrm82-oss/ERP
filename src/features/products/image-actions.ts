"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { FILE_MAX_BYTES, FILES_BUCKET, uploadProblemMessage } from "@/features/files/types";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";

import { isProductImageType, PRODUCT_IMAGE_TYPE_PROBLEM } from "./image";
import { productPath, productsPath } from "./paths";

// PRD-01 follow-up: a product's image through the shared files mechanism with the user's session (migration
// product_images). The database decides: whoever edits the catalog (owners, admins, the PRM-01 edit_catalog grant) of a
// writable business with the products key adds and removes one; PNG, JPEG or WebP only. The newest confirmed row is the
// image: a replacement waits beside the current one, and only once it is confirmed do the older rows go (their objects go
// with the nightly orphan cleanup), so a refused upload never loses the image (LIB-01's pattern).

const CANNOT_WRITE = "את תמונת המוצר מחליפים בעלים, מנהלי מערכת ומי שקיבל הרשאה לעריכת הקטלוג.";

const NO_IMAGE = "למוצר כבר אין תמונה. רעננו את הדף.";

const imageSchema = z.object({
  name: z.string().trim().min(1).max(200),
  size: z.number().int().min(1).max(FILE_MAX_BYTES),
  type: z.string().refine(isProductImageType),
});

function refresh(orgId: string, productId: string | null) {
  revalidatePath(productsPath(orgId));
  if (productId) revalidatePath(productPath(orgId, productId));
}

type Context = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>;

/**
 * Step 1: the new row (the database checks the rights, the type and the plan's storage). Only the caller's own unfinished
 * uploads to this product go first; the current image stays until the new one is confirmed (step 2).
 */
export async function prepareProductImageAction(
  orgId: string,
  productId: string,
  file: { name: string; size: number; type: string },
): Promise<{ ok: true; id: string; path: string } | { ok: false; message: string }> {
  const parsed = imageSchema.safeParse(file);
  if (!parsed.success) {
    if (typeof file?.size === "number" && file.size > FILE_MAX_BYTES) return fail(`הקובץ ${file.name} גדול מ-25 MB.`);
    return fail(PRODUCT_IMAGE_TYPE_PROBLEM);
  }
  const context = await actionContext(orgId, productId);
  if (!context.ok) return context;
  // an earlier upload of this person to this product that never finished (its object, if any, goes with the orphan cleanup)
  const { error: staleError } = await context.supabase
    .from("files")
    .delete()
    .eq("organization_id", orgId)
    .eq("product_id", productId)
    .eq("uploaded_by", context.user.id)
    .not("unconfirmed_since", "is", null);
  if (staleError) return fail(dbErrorMessage(staleError, "לא הצלחנו להתחיל את ההעלאה. נסו שוב."));
  const { data, error } = await context.supabase
    .from("files")
    .insert({ organization_id: orgId, product_id: productId, name: parsed.data.name, mime_type: parsed.data.type.toLowerCase(), size_bytes: parsed.data.size })
    .select("id, storage_path")
    .single();
  if (error) return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error, "לא הצלחנו להתחיל את ההעלאה."));
  return { ok: true, id: data.id, path: data.storage_path };
}

/** Removes a refused or failed upload: its object (when there is one), then its row. */
async function dropUpload(supabase: Context["supabase"], orgId: string, fileId: string): Promise<string | null> {
  const { data: row, error: readError } = await supabase.from("files").select("storage_path").eq("organization_id", orgId).eq("id", fileId).maybeSingle();
  if (readError) return dbErrorMessage(readError);
  if (row) {
    const { error: removeError } = await supabase.storage.from(FILES_BUCKET).remove([row.storage_path]);
    // the object stays; the row below still goes, and the orphan cleanup removes the object at night
    if (removeError) await serverLog("error", "products.image_object_remove_failed", { org_id: orgId, file_id: fileId });
  }
  const { error } = await supabase.from("files").delete().eq("organization_id", orgId).eq("id", fileId);
  return error ? dbErrorMessage(error) : null;
}

/**
 * Step 2: the upload is done (or failed, and the row goes away); the database reads what Storage really holds. Only once the
 * new image is confirmed do the product's earlier images go (rows made before it).
 */
export async function finishProductImageAction(orgId: string, productId: string, fileId: string, uploaded: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, uploaded)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, productId, fileId);
  if (!context.ok) return context;
  if (!uploaded) {
    const problem = await dropUpload(context.supabase, orgId, fileId);
    refresh(orgId, productId);
    return problem ? fail(problem) : ok();
  }
  const { data: verdict, error } = await context.supabase.rpc("confirm_file_upload", { p_org: orgId, p_file: fileId });
  // not answered: the row keeps waiting (hidden); pg_cron crm-file-confirm checks it within minutes
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לסיים את ההעלאה. נסו שוב."));
  const answer = (verdict ?? {}) as { ok?: boolean; reason?: string };
  if (answer.ok !== true) {
    const problem = await dropUpload(context.supabase, orgId, fileId);
    refresh(orgId, productId);
    const reason = answer.reason === "type" ? PRODUCT_IMAGE_TYPE_PROBLEM : uploadProblemMessage(answer.reason);
    return fail(problem ? `${reason} ${problem}` : reason);
  }
  const { data: row, error: rowError } = await context.supabase
    .from("files")
    .select("product_id, created_at")
    .eq("organization_id", orgId)
    .eq("id", fileId)
    .maybeSingle();
  if (rowError) return fail(dbErrorMessage(rowError));
  if (row?.product_id) {
    const { error: oldError } = await context.supabase
      .from("files")
      .delete()
      .eq("organization_id", orgId)
      .eq("product_id", row.product_id)
      .is("unconfirmed_since", null)
      .lt("created_at", row.created_at)
      .neq("id", fileId);
    refresh(orgId, productId);
    // the new image is the current one already (the newest confirmed); the earlier one only waits to be removed
    if (oldError) return fail(`התמונה החדשה נשמרה, אבל לא הצלחנו להסיר את הקודמת. ${dbErrorMessage(oldError)}`);
  }
  refresh(orgId, productId);
  return ok();
}

/** Removes the product's image (every confirmed row of it; their objects go with the nightly orphan cleanup). */
export async function removeProductImageAction(orgId: string, productId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, productId);
  if (!context.ok) return context;
  // there may simply be no image (removed meanwhile): say so, not "no permission"
  const { count, error: readError } = await context.supabase
    .from("files")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .eq("product_id", productId)
    .is("unconfirmed_since", null);
  if (readError) return fail(dbErrorMessage(readError));
  if (!count) {
    refresh(orgId, productId);
    return fail(NO_IMAGE);
  }
  const { data, error } = await context.supabase
    .from("files")
    .delete()
    .eq("organization_id", orgId)
    .eq("product_id", productId)
    .is("unconfirmed_since", null)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר את התמונה. נסו שוב."));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId, productId);
  return ok();
}
