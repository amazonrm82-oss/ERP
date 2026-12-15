"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { billingProviderCode } from "@/features/subscription-billing/providers/select";

// WA-06 (owner (751) א): the owner loads the WhatsApp wallet with the saved payment method. Every rule lives in the database
// (public.billing_whatsapp_pack_begin: the owner, the business, the amount on sale, the price recomputed under lock); the charge
// is made by the background worker, never in this request.

const amountSchema = z.number().int().min(100).max(10_000_000);
const keySchema = z.guid();
const totalSchema = z.number().int().min(1);

export async function buyWhatsAppPackAction(orgId: string, key: string, amount: number, shownTotal: number): Promise<ActionResult> {
  if (!validArg(amountSchema, amount) || !validArg(keySchema, key) || !validArg(totalSchema, shownTotal)) return fail(INVALID_ARGS);
  if (!billingProviderCode()) return fail("טעינה בתשלום מתוך המערכת עוד לא זמינה. כדי לטעון את הארנק, דברו איתנו.");
  const context = await actionContext(orgId, key);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_whatsapp_pack_begin", { p_org: orgId, p_key: key, p_amount: amount, p_shown_total: shownTotal });
  if (error) return fail(dbErrorMessage(error));
  const status = data && typeof data === "object" && !Array.isArray(data) ? String((data as Record<string, unknown>).status ?? "") : "";
  revalidatePath(paths.settingsPlan(orgId));
  if (status === "paid") return { ok: true, message: "הסכום נטען לארנק." };
  if (status === "pending") return { ok: true, message: "החיוב נשלח לספק הסליקה. הסכום ייטען לארנק כשהחיוב יעבור." };
  if (status === "failed") return fail("החיוב לא עבר. בדקו את אמצעי התשלום ונסו שוב.");
  return { ok: true, message: "הבקשה כבר נשלחה. רעננו את הדף." };
}
