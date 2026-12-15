"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { isUuid } from "@/lib/paths";

import { CONVERSATION_STATUSES, isConversationKind } from "./model";
import { conversationPath, inboxPath } from "./paths";

const stateSchema = z.object({
  status: z.enum(CONVERSATION_STATUSES),
  // "" = not assigned
  assigned_to: z.union([z.literal(""), z.string().refine(isUuid)]),
});

/**
 * MSG-07: the conversation's status and assignee, with the user's session. conversation_states_update lets a writer who
 * reads the record change them; the database judges the assignee (hint conversation:assignee). 0 rows = not permitted.
 */
export async function updateConversationAction(
  orgId: string,
  kind: string,
  recordId: string,
  stateId: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const context = await actionContext(orgId, recordId, stateId);
  if (!context.ok) return context;
  if (!isConversationKind(kind)) return fail(NOT_FOUND_OR_FORBIDDEN);
  const parsed = stateSchema.safeParse({ status: formData.get("status"), assigned_to: formData.get("assigned_to") ?? "" });
  if (!parsed.success) return fail("בחרו מצב ונציג מהרשימה.");
  const { data, error } = await context.supabase
    .from("conversation_states")
    .update({ status: parsed.data.status, assigned_to: parsed.data.assigned_to || null })
    .eq("organization_id", orgId)
    .eq("id", stateId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את השיחה. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(conversationPath(orgId, kind, recordId));
  revalidatePath(inboxPath(orgId));
  return { ok: true, message: "השיחה עודכנה." };
}
