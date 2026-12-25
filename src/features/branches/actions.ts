"use server";

import { listRoutingRules } from "@/features/lead-distribution/queries";
import { ruleConditionText } from "@/features/lead-distribution/settings";
import { listBranchOptions } from "./queries";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { parseWorkingHours } from "@/features/profile/working-hours";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";
import type { Json } from "@/lib/database.types";

import { BRANCH_ADDRESS_MAX, BRANCH_PHONE_MAX, cleanBranchName, cleanBranchText } from "./model";
import { branchesPath } from "./paths";

// BRN-01: owners and admins of a writable business whose plan holds `branches` add and change branches; switching one
// off and removing one need no plan. RLS and the database's guard refuse everyone else (0 rows / 42501 / feature:branches).

const NAME_TAKEN = "כבר יש סניף בשם הזה. בחרו שם אחר.";
const uuid = z.string().uuid();

type BranchValues = {
  name: string;
  address: string | null;
  phone: string | null;
  working_hours: Json | null;
  contact_user_id: string | null;
};

function readBranch(formData: FormData): { ok: true; values: BranchValues } | { ok: false; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const name = cleanBranchName(formData.get("name"));
  if (!name.ok) fieldErrors.name = name.message;
  const address = cleanBranchText(formData.get("address"), BRANCH_ADDRESS_MAX, "הכתובת");
  if (!address.ok) fieldErrors.address = address.message;
  const phone = cleanBranchText(formData.get("phone"), BRANCH_PHONE_MAX, "הטלפון");
  if (!phone.ok) fieldErrors.phone = phone.message;
  const hours = parseWorkingHours(formData);
  if (!hours.ok) fieldErrors.working_hours = hours.message;
  const contactRaw = formData.get("contact_user_id");
  const contact = typeof contactRaw === "string" ? contactRaw.trim() : "";
  if (contact !== "" && !uuid.safeParse(contact).success) fieldErrors.contact_user_id = "האחראי שנבחר אינו ברשימה.";
  if (Object.keys(fieldErrors).length > 0 || !name.ok || !address.ok || !phone.ok || !hours.ok) return { ok: false, fieldErrors };
  return {
    ok: true,
    values: {
      name: name.value as string,
      address: address.value,
      phone: phone.value,
      // no day ticked = no hours shown
      working_hours: Object.keys(hours.hours).length > 0 ? (hours.hours as Json) : null,
      contact_user_id: contact === "" ? null : contact,
    },
  };
}

function saveFailed(error: { code?: string } | null, fallback: string): string {
  // the unique name per business (branches_org_name_key)
  if (error?.code === "23505") return NAME_TAKEN;
  return dbErrorMessage(error, fallback);
}

function revalidateBranches(orgId: string) {
  revalidatePath(branchesPath(orgId));
  revalidatePath(paths.org(orgId), "layout");
}

export async function addBranchAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readBranch(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { error } = await context.supabase.from("branches").insert({ organization_id: orgId, ...read.values });
  if (error) return fail(saveFailed(error, "לא הצלחנו להוסיף את הסניף. נסו שוב."), { values: formValues(formData) });
  revalidateBranches(orgId);
  return ok();
}

export async function updateBranchAction(orgId: string, branchId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, branchId);
  if (!context.ok) return context;
  const read = readBranch(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase
    .from("branches")
    .update(read.values)
    .eq("organization_id", orgId)
    .eq("id", branchId)
    .select("id");
  if (error) return fail(saveFailed(error, "לא הצלחנו לשמור את הסניף. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidateBranches(orgId);
  return ok();
}

/** "The rule 'ליד מהסניף X הולך ל...' uses the branch", with where to change it; the plain message when the rule is unreadable. */
async function inRuleMessage(orgId: string, ruleId: string): Promise<string> {
  const plain = dbErrorMessage({ code: "P0001", hint: "branch:in_rule" });
  if (!uuid.safeParse(ruleId.trim()).success) return plain;
  try {
    const [rules, choices] = await Promise.all([listRoutingRules(orgId), listBranchOptions(orgId)]);
    const rule = rules.find((r) => r.id === ruleId.trim());
    if (!rule) return plain;
    const condition = ruleConditionText(rule, { branch: rule.branchId ? choices.find((b) => b.id === rule.branchId)?.name : undefined });
    return `אי אפשר למחוק את הסניף: הכלל "${condition}" (כלל מספר ${rules.indexOf(rule) + 1}) בהגדרות חלוקת הלידים משתמש בו. שנו או מחקו את הכלל, ואז מחקו את הסניף, או כבו את הסניף במקום זה.`;
  } catch {
    return plain;
  }
}

/** A branch switched off stays on its records and leaves the pickers. */
export async function setBranchActiveAction(orgId: string, branchId: string, isActive: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, isActive)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, branchId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("branches")
    .update({ is_active: isActive === true })
    .eq("organization_id", orgId)
    .eq("id", branchId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateBranches(orgId);
  return ok();
}

/**
 * Removing a branch leaves its leads, deals, meetings and documents without a branch. RVW-154 א: a branch that still holds
 * more than 500 of them is refused in the database (hint branch:many_records); the message says to switch it off.
 */
export async function deleteBranchAction(orgId: string, branchId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, branchId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("branches").delete().eq("organization_id", orgId).eq("id", branchId).select("id");
  // BRN-02 (owner (545) ב): a branch a distribution rule uses stays; the message names the rule
  if (error?.hint === "branch:in_rule") return fail(await inRuleMessage(orgId, error.details ?? ""));
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateBranches(orgId);
  return ok();
}

/**
 * A member's default branch ("" = none): the member themselves, or an owner/admin for anyone (RLS decides). Update and
 * select back, insert only when no row changed, retry the update once on 23505 (CLAUDE.md: never PostgREST upsert here).
 */
export async function setMemberDefaultBranchAction(orgId: string, userId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!uuid.safeParse(userId).success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, userId);
  if (!context.ok) return context;
  const raw = formData.get("branch_id");
  const branchId = typeof raw === "string" ? raw.trim() : "";
  if (branchId !== "" && !uuid.safeParse(branchId).success) return fail("הסניף שנבחר אינו ברשימה.");
  const failed = "לא הצלחנו לשמור את סניף ברירת המחדל. נסו שוב.";
  if (branchId === "") {
    const { data, error } = await context.supabase
      .from("member_default_branches")
      .delete()
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .select("id");
    if (error) return fail(dbErrorMessage(error, failed));
    // RVW-155: 0 rows removed. For someone else RLS may have refused, so say so. For oneself it is "nothing to remove"
    // only when no row exists: a row that is still there was refused (a read-only business, or no right to write).
    if ((data ?? []).length === 0) {
      if (userId !== context.user.id) return fail(NOT_FOUND_OR_FORBIDDEN);
      const left = await context.supabase
        .from("member_default_branches")
        .select("id")
        .eq("organization_id", orgId)
        .eq("user_id", userId)
        .limit(1);
      if (left.error) return fail(dbErrorMessage(left.error, failed));
      if ((left.data ?? []).length > 0) return fail(NOT_FOUND_OR_FORBIDDEN);
      return { ok: true, message: "לא הייתה ברירת מחדל." };
    }
    revalidateBranches(orgId);
    return { ok: true, message: "סניף ברירת המחדל הוסר." };
  }
  const update = () =>
    context.supabase.from("member_default_branches").update({ branch_id: branchId }).eq("organization_id", orgId).eq("user_id", userId).select("id");
  let { data, error } = await update();
  if (error) return fail(dbErrorMessage(error, failed));
  if ((data ?? []).length === 0) {
    const inserted = await context.supabase
      .from("member_default_branches")
      .insert({ organization_id: orgId, user_id: userId, branch_id: branchId })
      .select("id");
    if (inserted.error?.code === "23505") {
      ({ data, error } = await update());
      if (error) return fail(dbErrorMessage(error, failed));
      if ((data ?? []).length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
    } else if (inserted.error) {
      return fail(dbErrorMessage(inserted.error, failed));
    }
  }
  revalidateBranches(orgId);
  return { ok: true, message: "סניף ברירת המחדל נשמר." };
}
