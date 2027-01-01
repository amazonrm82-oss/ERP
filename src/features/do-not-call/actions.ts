"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { DO_NOT_CALL_KINDS, DO_NOT_CALL_REASONS, DO_NOT_CALL_REMOVED_REASONS, type DoNotCallKind } from "./model";

const kindArg = z.enum(DO_NOT_CALL_KINDS);
const reasonArg = z.enum(DO_NOT_CALL_REASONS);
const removedArg = z.enum(DO_NOT_CALL_REMOVED_REASONS);

function recordPath(orgId: string, kind: DoNotCallKind, id: string): string {
  return kind === "lead" ? paths.lead(orgId, id) : paths.contact(orgId, id);
}

/** CNS-12: marks the record's phone "אל תתקשר" (whoever may edit the record; the database decides). */
export async function markDoNotCallAction(orgId: string, kind: DoNotCallKind, id: string, reason: string): Promise<ActionResult> {
  const context = await actionContext(orgId, id);
  if (!context.ok) return context;
  if (!validArg(kindArg, kind) || !validArg(reasonArg, reason)) return fail(INVALID_ARGS);
  const { error } = await context.supabase.rpc("do_not_call_mark", { p_org: orgId, p_kind: kind, p_id: id, p_reason: reason });
  if (error) {
    return fail(error.code === "42501" ? "אין הרשאה לסמן את הרשומה הזאת." : dbErrorMessage(error));
  }
  revalidatePath(recordPath(orgId, kind, id));
  return ok();
}

/** CNS-12: removes the mark (owners and admins, as every blocklist removal). */
export async function unmarkDoNotCallAction(orgId: string, kind: DoNotCallKind, id: string, reason: string): Promise<ActionResult<{ stillListed: boolean }>> {
  const context = await actionContext(orgId, id);
  if (!context.ok) return context;
  if (!validArg(kindArg, kind) || !validArg(removedArg, reason)) return fail(INVALID_ARGS);
  const { data, error } = await context.supabase.rpc("do_not_call_unmark", { p_org: orgId, p_kind: kind, p_id: id, p_reason: reason });
  if (error) {
    return fail(error.code === "42501" ? "רק בעלים ומנהלי מערכת מסירים את הסימון." : dbErrorMessage(error));
  }
  const stillListed = z.object({ still_listed: z.boolean() }).safeParse(data).data?.still_listed ?? false;
  revalidatePath(recordPath(orgId, kind, id));
  return ok({ stillListed });
}
