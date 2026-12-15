"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { recordPage } from "@/lib/record-types";

import { queuedWhatsAppMessage, RECORD_WHATSAPP_KINDS } from "./logic";

const contentSchema = z.union([
  z.object({ text: z.string().min(1).max(5000) }).strict(),
  z.object({ templateId: z.string().uuid(), variables: z.array(z.string().max(1000)).max(20) }).strict(),
]);

/**
 * WA-03 outbound (owner (761) א): queues a WhatsApp message with the user's session through public.whatsapp_send, which reads
 * the record and the template with the user's rights and judges everything again (the window, the template's approval and
 * values, the wallet; no service key). The message itself is judged by the queue's send check (consent, blocklist, pause,
 * hours, caps) and charged from the wallet by the worker's composer when it is its turn.
 */
export async function sendRecordWhatsAppAction(orgId: string, kind: string, recordId: string, content: unknown): Promise<ActionResult> {
  if (!validArg(z.enum(RECORD_WHATSAPP_KINDS), kind) || !validArg(contentSchema, content)) {
    return fail(INVALID_ARGS);
  }
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const parsed = contentSchema.parse(content);
  const { data, error } = await context.supabase.rpc("whatsapp_send", {
    p_org: orgId,
    p_kind: kind,
    p_record: recordId,
    p_text: "text" in parsed ? parsed.text : null,
    p_template: "templateId" in parsed ? parsed.templateId : null,
    p_variables: "templateId" in parsed ? parsed.variables : null,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשלוח את ההודעה. נסו שוב."));
  const paused = Boolean(data && typeof data === "object" && !Array.isArray(data) && (data as Record<string, unknown>).paused === true);
  revalidatePath(recordPage(kind, orgId, recordId));
  return { ok: true, message: queuedWhatsAppMessage(paused) };
}
