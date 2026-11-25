"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { billingProviderCode } from "@/features/subscription-billing/providers/select";

// SMS-04 / BIL-13 (owner (510) א): the owner buys an SMS pack with the saved payment method. Every rule lives in the database
// (public.billing_sms_pack_begin: the owner, the business, the price recomputed under lock); the charge is made by the
// background worker, never in this request.

const packSchema = z.union([z.literal(300), z.literal(1000), z.literal(5000)]);
const keySchema = z.guid();
const totalSchema = z.number().int().min(1);

export async function buySmsPackAction(orgId: string, key: string, pack: number, shownTotal: number): Promise<ActionResult> {
  if (!validArg(packSchema, pack) || !validArg(keySchema, key) || !validArg(totalSchema, shownTotal)) return fail(INVALID_ARGS);
  if (!billingProviderCode()) return fail("רכישה מתוך המערכת עוד לא זמינה. כדי לרכוש חבילה, דברו איתנו.");
  const context = await actionContext(orgId, key);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_sms_pack_begin", { p_org: orgId, p_key: key, p_pack: pack, p_shown_total: shownTotal });
  if (error) return fail(dbErrorMessage(error));
  const status = data && typeof data === "object" && !Array.isArray(data) ? String((data as Record<string, unknown>).status ?? "") : "";
  revalidatePath(paths.settingsPlan(orgId));
  if (status === "paid") return { ok: true, message: "החבילה נטענה ליתרה." };
  if (status === "pending") return { ok: true, message: "החיוב נשלח לספק הסליקה. החבילה תיטען ליתרה כשהחיוב יעבור." };
  if (status === "failed") return fail("החיוב לא עבר. בדקו את אמצעי התשלום ונסו שוב.");
  return { ok: true, message: "הבקשה כבר נשלחה. רעננו את הדף." };
}
