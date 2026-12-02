"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { recordPage } from "@/lib/record-types";

import { SHARE_COLUMN, SHARE_LEVELS, isShareKind, readEndsOn, type ShareLevel } from "./model";

// REC-12: owners, admins and team managers share a record they may edit (RLS and app.record_shares_guard judge it again);
// the plan key record_sharing is needed to add or change a share, never to remove one.

export async function addRecordShareAction(orgId: string, kind: string, recordId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const userId = String(formData.get("user_id") ?? "");
  const context = await actionContext(orgId, recordId, userId);
  if (!context.ok) return context;
  if (!isShareKind(kind)) return fail(NOT_FOUND_OR_FORBIDDEN);
  const level = String(formData.get("level") ?? "");
  const endsOn = readEndsOn(formData.get("ends_on"));
  if (!(SHARE_LEVELS as readonly string[]).includes(level)) return fail("בחרו צפייה או עריכה.");
  if (!endsOn.ok) return fail("התאריך אינו תקין.");
  const column = SHARE_COLUMN[kind];
  const { error } = await context.supabase.from("record_shares").insert({
    organization_id: orgId,
    lead_id: column === "lead_id" ? recordId : null,
    contact_id: column === "contact_id" ? recordId : null,
    company_id: column === "company_id" ? recordId : null,
    deal_id: column === "deal_id" ? recordId : null,
    user_id: userId,
    level: level as ShareLevel,
    ends_on: endsOn.value,
  });
  if (error) {
    if (error.code === "23505") return fail("הרשומה כבר משותפת עם המשתמש הזה. הסירו את השיתוף הקיים כדי לשנות אותו.");
    return fail(dbErrorMessage(error, "לא הצלחנו לשתף. נסו שוב."));
  }
  revalidatePath(recordPage(kind, orgId, recordId));
  return { ok: true, message: "הרשומה שותפה." };
}

export async function removeRecordShareAction(orgId: string, kind: string, recordId: string, shareId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, recordId, shareId);
  if (!context.ok) return context;
  if (!isShareKind(kind)) return fail(NOT_FOUND_OR_FORBIDDEN);
  const { data, error } = await context.supabase.from("record_shares").delete().eq("organization_id", orgId).eq("id", shareId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר את השיתוף. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(recordPage(kind, orgId, recordId));
  return ok();
}
