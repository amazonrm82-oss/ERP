"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

import { sensitiveModePath } from "./paths";
import { SENSITIVE_MODE_TEXTS } from "./texts";

/**
 * PRV-05: turns the business's sensitive information mode on or off through public.sensitive_mode_set (the database checks
 * the role, the business's state and, for turning it on, that the caller's own session passed two-step verification; it
 * also sets the business's two-step verification requirement).
 */
export async function setSensitiveModeAction(orgId: string, on: boolean, _prev: FormState, _formData: FormData): Promise<FormState> {
  void _prev;
  void _formData;
  if (!validArg(booleanArg, on)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("sensitive_mode_set", { p_org: orgId, p_on: on });
  if (error) {
    if (error.hint === "mfa:self_first") return fail(SENSITIVE_MODE_TEXTS.selfFirst);
    if (error.code === "42501") return fail(SENSITIVE_MODE_TEXTS.adminsOnly);
    return fail(dbErrorMessage(error, SENSITIVE_MODE_TEXTS.failed));
  }
  revalidatePath(sensitiveModePath(orgId));
  return { ok: true, message: on ? SENSITIVE_MODE_TEXTS.turnedOn : SENSITIVE_MODE_TEXTS.turnedOff };
}
