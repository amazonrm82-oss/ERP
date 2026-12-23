"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { inboundEmailReady } from "@/features/inbound-email/providers/select";
import { cardFieldsErrorMessage } from "@/features/message-templates/card-fields";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { recordPage } from "@/lib/record-types";

import { queuedMessage, RECORD_EMAIL_KINDS, RECORD_EMAIL_MAX_FILES, scheduledMessage } from "./logic";
import { scheduledAtText } from "./schedule";

const filesArg = z.array(z.string().uuid()).max(RECORD_EMAIL_MAX_FILES * 2);

/**
 * EML-02: queues the email with the user's session through public.record_email_send, which reads the record, the
 * template, the record's files and the library items with the user's rights and judges everything again (hard rule: no service key). The message
 * itself is judged by the queue's send check (consent, blocklist, pause, hours, caps) when it is its turn.
 */
export async function sendRecordEmailAction(
  orgId: string,
  kind: string,
  recordId: string,
  templateId: string,
  fileIds: string[],
  libraryItemIds: string[] = [],
  // EML-06: the chosen send time (a UTC instant); null = now. The database judges it again (app.record_email_send_at_ok).
  sendAt: string | null = null,
): Promise<ActionResult> {
  if (
    !validArg(z.enum(RECORD_EMAIL_KINDS), kind) ||
    !validArg(filesArg, fileIds) ||
    !validArg(filesArg, libraryItemIds) ||
    !validArg(z.string().datetime().nullable(), sendAt)
  ) {
    return fail(INVALID_ARGS);
  }
  if (sendAt !== null && new Date(sendAt).getTime() <= Date.now()) return fail("בחרו מועד מאוחר יותר מעכשיו.");
  const context = await actionContext(orgId, recordId, templateId);
  if (!context.ok) {
    return context;
  }
  const args = {
    p_org: orgId,
    p_kind: kind,
    p_record: recordId,
    p_template: templateId,
    p_files: [...new Set(fileIds)],
    p_library_items: [...new Set(libraryItemIds)],
  };
  const { data, error } =
    sendAt === null ? await context.supabase.rpc("record_email_send", args) : await context.supabase.rpc("record_email_send_at", { ...args, p_send_at: sendAt });
  if (error) {
    return fail(cardFieldsErrorMessage(error) ?? dbErrorMessage(error, "לא הצלחנו לשלוח את האימייל. נסו שוב."));
  }
  const paused = Boolean(data && typeof data === "object" && !Array.isArray(data) && (data as Record<string, unknown>).paused === true);
  revalidatePath(recordPage(kind, orgId, recordId));
  if (sendAt !== null) {
    // RVW-225: the business's own zone, read on the server (never the browser's); the email is already scheduled, so a failed
    // read or an unknown zone only changes how the time is written, never the answer
    const zone = await context.supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
    const timeZone = zone.error ? "Asia/Jerusalem" : (zone.data?.timezone ?? "Asia/Jerusalem");
    return { ok: true, message: scheduledMessage(scheduledAtText(sendAt, timeZone), inboundEmailReady()) };
  }
  return { ok: true, message: queuedMessage(paused, inboundEmailReady()) };
}

/** EML-06: cancels a scheduled card email that still waits (its sender, or an owner or admin; the database decides). */
export async function cancelScheduledEmailAction(orgId: string, kind: string, recordId: string, jobId: string): Promise<ActionResult> {
  if (!validArg(z.enum(RECORD_EMAIL_KINDS), kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId, jobId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("record_email_cancel", { p_org: orgId, p_job: jobId });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לבטל את האימייל. נסו שוב."));
  const answer = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  if (answer.ok !== true) return fail(answer.reason === "sent" ? "האימייל כבר נשלח." : "האימייל כבר לא ממתין, ואי אפשר לבטל אותו.");
  revalidatePath(recordPage(kind, orgId, recordId));
  return { ok: true, message: "האימייל המתוזמן בוטל." };
}
