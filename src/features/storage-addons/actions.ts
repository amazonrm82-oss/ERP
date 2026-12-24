"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { billingProviderCode } from "@/features/subscription-billing/providers/select";

// BIL-13 storage add-ons (backlog 20א): the owner chooses, changes or removes the storage add-on. Every rule lives in the
// database (public.billing_storage_addon_set: the owner, the business, the size on sale at the price shown, no open charge);
// nothing is charged now, the add-on joins the next renewal.

const gbSchema = z.number().int().min(1).max(10_000).nullable();
const priceSchema = z.number().int().min(1).nullable();

export async function setStorageAddonAction(orgId: string, gb: number | null, shownMonthly: number | null): Promise<ActionResult> {
  if (!validArg(gbSchema, gb) || !validArg(priceSchema, shownMonthly) || (gb !== null && shownMonthly === null)) return fail(INVALID_ARGS);
  if (gb !== null && !billingProviderCode()) return fail("הוספת אחסון מתוך המערכת עוד לא זמינה. כדי להוסיף אחסון, דברו איתנו.");
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_storage_addon_set", { p_org: orgId, p_gb: gb, p_shown_monthly: shownMonthly });
  if (error) return fail(dbErrorMessage(error));
  const r = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  revalidatePath(paths.settingsPlan(orgId));
  if (r.status === "removed") {
    return {
      ok: true,
      message: r.over_limit === true
        ? "תוספת האחסון הוסרה. השימוש גבוה מהמכסה, ולכן אי אפשר להעלות קבצים חדשים עד שמפנים מקום. שום קובץ לא נמחק."
        : "תוספת האחסון הוסרה.",
    };
  }
  if (r.status === "set") return { ok: true, message: "תוספת האחסון נוספה ונכנסה לתוקף. היא תחויב בחידוש המנוי הבא." };
  return { ok: true, message: "לא היה מה לשנות." };
}
