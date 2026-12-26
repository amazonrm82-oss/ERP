"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { FORECAST_CATEGORIES } from "./categories";

const categoryArg = z.enum(FORECAST_CATEGORIES).nullable();

/** GOL-05: the rep's forecast category on a deal, or none (whoever may edit the deal; the database decides). */
export async function setForecastCategoryAction(orgId: string, dealId: string, category: string | null): Promise<ActionResult> {
  if (!validArg(categoryArg, category)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, dealId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("deals")
    .update({ forecast_category: categoryArg.parse(category) })
    .eq("organization_id", orgId)
    .eq("id", dealId)
    .is("deleted_at", null)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(paths.deal(orgId, dealId));
  return ok();
}
