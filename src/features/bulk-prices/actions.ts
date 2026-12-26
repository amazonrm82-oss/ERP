"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { BULK_ROUNDINGS, BULK_TARGETS, parseBulkPercent } from "@/features/price-lists/bulk";
import { priceListPath } from "@/features/price-lists/paths";
import { productsPath } from "@/features/products/paths";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

// PL-05: the preview and the update, with the user's session; public.price_bulk_preview / _apply (invoker) decide.

const CANNOT = "אין לכם הרשאה לעדכן מחירים. מעדכנים בעלים, מנהלי מערכת ומי שקיבל הרשאה לערוך את הקטלוג.";
const inputSchema = z.object({
  target: z.enum(BULK_TARGETS),
  targetId: z.guid(),
  percent: z.string().max(20),
  rounding: z.enum(BULK_ROUNDINGS),
});
export type BulkInput = z.infer<typeof inputSchema>;

export type BulkPreviewRow = { id: string; name: string; minQuantity: number | null; oldAgorot: number; newAgorot: number };
export type BulkPreview = {
  count: number;
  more: boolean;
  fingerprint: string;
  tooHigh: boolean;
  tooMany: boolean;
  skippedDiscount: number;
  rows: BulkPreviewRow[];
};

const previewSchema = z.object({
  count: z.number(),
  more: z.boolean(),
  fingerprint: z.string(),
  too_high: z.boolean(),
  too_many: z.boolean(),
  skipped_discount: z.number(),
  rows: z.array(
    z.object({ id: z.string(), name: z.string(), min_quantity: z.number().nullable(), old_agorot: z.number(), new_agorot: z.number() }),
  ),
});

const PERCENT_INVALID = "אחוז בין -50 ל-100, לא 0, למשל 5 או 2.5.";
const errorText = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));

export async function previewBulkPricesAction(orgId: string, input: unknown): Promise<ActionResult<BulkPreview>> {
  if (!validArg(inputSchema, input)) return fail(INVALID_ARGS);
  const percentBp = parseBulkPercent(input.percent);
  if (percentBp === null) return fail(PERCENT_INVALID);
  const context = await actionContext(orgId, input.targetId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("price_bulk_preview", {
    p_org: orgId,
    p_target: input.target,
    p_target_id: input.targetId,
    p_percent_bp: percentBp,
    p_rounding: input.rounding,
  });
  if (error) return fail(errorText(error));
  const parsed = previewSchema.safeParse(data);
  if (!parsed.success) return fail("התצוגה המקדימה נכשלה. נסו שוב.");
  const p = parsed.data;
  return ok({
    count: p.count,
    more: p.more,
    fingerprint: p.fingerprint,
    tooHigh: p.too_high,
    tooMany: p.too_many,
    skippedDiscount: p.skipped_discount,
    rows: p.rows.map((r) => ({ id: r.id, name: r.name, minQuantity: r.min_quantity, oldAgorot: r.old_agorot, newAgorot: r.new_agorot })),
  });
}

export async function applyBulkPricesAction(orgId: string, input: unknown, fingerprint: unknown): Promise<ActionResult<{ updated: number }>> {
  if (!validArg(inputSchema, input) || !validArg(z.string().regex(/^[0-9a-f]{32}$/), fingerprint)) return fail(INVALID_ARGS);
  const percentBp = parseBulkPercent(input.percent);
  if (percentBp === null) return fail(PERCENT_INVALID);
  const context = await actionContext(orgId, input.targetId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("price_bulk_apply", {
    p_org: orgId,
    p_target: input.target,
    p_target_id: input.targetId,
    p_percent_bp: percentBp,
    p_rounding: input.rounding,
    p_fingerprint: fingerprint,
  });
  if (error) return fail(errorText(error));
  const parsed = z.object({ updated: z.number() }).safeParse(data);
  if (!parsed.success) return fail("העדכון נכשל. נסו שוב.");
  revalidatePath(productsPath(orgId));
  if (input.target === "price_list") revalidatePath(priceListPath(orgId, input.targetId));
  return ok({ updated: parsed.data.updated }, `עודכנו ${parsed.data.updated.toLocaleString("he-IL")} מחירים.`);
}
