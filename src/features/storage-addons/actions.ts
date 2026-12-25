"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { billingProviderCode } from "@/features/subscription-billing/providers/select";

// BIL-13 storage add-ons (owner (862) ג, (864) א): the owner chooses, changes or removes the storage add-on. Every rule lives in
// the database (public.billing_storage_addon_set: the owner, the business, the size on sale at the total shown, no open charge).
// A first or larger size is charged by the background worker, never in this request, and takes effect only once paid; a
// smaller size or a removal waits for the end of the paid period.

const gbSchema = z.number().int().min(1).max(10_000).nullable();
const keySchema = z.guid();
const totalSchema = z.number().int().min(0).nullable();

export async function setStorageAddonAction(orgId: string, key: string, gb: number | null, shownTotal: number | null): Promise<ActionResult> {
  if (!validArg(gbSchema, gb) || !validArg(keySchema, key) || !validArg(totalSchema, shownTotal)) return fail(INVALID_ARGS);
  if (shownTotal !== null && !billingProviderCode()) return fail("הוספת אחסון מתוך המערכת עוד לא זמינה. כדי להוסיף אחסון, דברו איתנו.");
  const context = await actionContext(orgId, key);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_storage_addon_set", { p_org: orgId, p_key: key, p_gb: gb, p_shown_total: shownTotal });
  if (error) return fail(dbErrorMessage(error));
  const r = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  revalidatePath(paths.settingsPlan(orgId));
  switch (r.status) {
    case "pending":
      return { ok: true, message: "החיוב נשלח לספק הסליקה. התוספת תיכנס לתוקף כשהחיוב יעבור." };
    case "paid":
    case "set":
      return { ok: true, message: "תוספת האחסון נכנסה לתוקף." };
    case "scheduled":
      return { ok: true, message: gb === null ? "התוספת תוסר בסוף התקופה ששולמה. עד אז היא נשארת בתוקף." : "התוספת תוקטן בסוף התקופה ששולמה. עד אז הגודל הנוכחי נשאר בתוקף." };
    case "unscheduled":
      return { ok: true, message: "השינוי המתוכנן בוטל. התוספת נשארת כמו שהיא." };
    case "removed":
      return {
        ok: true,
        message: r.over_limit === true
          ? "תוספת האחסון הוסרה. השימוש גבוה מהמכסה, ולכן אי אפשר להעלות קבצים חדשים עד שמפנים מקום. שום קובץ לא נמחק."
          : "תוספת האחסון הוסרה.",
      };
    case "failed":
      return fail("החיוב לא עבר. בדקו את אמצעי התשלום ונסו שוב.");
    default:
      return { ok: true, message: "לא היה מה לשנות." };
  }
}
