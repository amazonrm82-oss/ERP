"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { BUILT_MEMBER_PERMISSIONS, isMemberPermission } from "@/features/permissions/keys";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { BASE_ROLES, cleanRoleName, deniableKeys, scopesFromForm, type BaseRole } from "./matrix";
import { customRolePath, customRolesPath, memberCustomRolePath } from "./paths";

// PRM-03: owners, and admins without a custom role, of a writable business whose plan holds `custom_roles` add and change
// custom roles; removing one needs no plan. RLS, app.custom_roles_guard and set_member_custom_role judge every call again.

const NAME_TAKEN = "כבר יש תפקיד בשם הזה. בחרו שם אחר.";
const MATRIX_INVALID = "אחת הבחירות בטבלה אינה מתאימה לתפקיד. רעננו את הדף ונסו שוב.";

function readDenied(base: BaseRole, formData: FormData): string[] | null {
  const denied = formData.getAll("denied").map(String);
  const allowed = deniableKeys(base, BUILT_MEMBER_PERMISSIONS);
  if (!denied.every((key) => isMemberPermission(key) && allowed.includes(key))) return null;
  return [...new Set(denied)];
}

function saveFailed(error: { code?: string } | null, fallback: string): string {
  if (error?.code === "23505") return NAME_TAKEN;
  return dbErrorMessage(error, fallback);
}

function revalidateRoles(orgId: string) {
  revalidatePath(customRolesPath(orgId));
  revalidatePath(paths.settingsUsers(orgId));
}

export async function createCustomRoleAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const name = cleanRoleName(formData.get("name"));
  const baseRaw = String(formData.get("base_role") ?? "");
  if (!name.ok) return fail(name.message, { fieldErrors: { name: name.message }, values: formValues(formData) });
  if (!(BASE_ROLES as readonly string[]).includes(baseRaw)) return fail("בחרו את התפקיד שממנו משכפלים.", { values: formValues(formData) });
  const { data, error } = await context.supabase
    .from("custom_roles")
    .insert({ organization_id: orgId, name: name.value, base_role: baseRaw as BaseRole, scopes: {}, denied: [] })
    .select("id")
    .single();
  if (error) return fail(saveFailed(error, "לא הצלחנו ליצור את התפקיד. נסו שוב."), { values: formValues(formData) });
  revalidateRoles(orgId);
  redirect(customRolePath(orgId, data.id));
}

export async function updateCustomRoleAction(orgId: string, roleId: string, base: BaseRole, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, roleId);
  if (!context.ok) return context;
  if (!(BASE_ROLES as readonly string[]).includes(base)) return fail(MATRIX_INVALID);
  const name = cleanRoleName(formData.get("name"));
  if (!name.ok) return fail(name.message, { fieldErrors: { name: name.message } });
  const scopes = scopesFromForm(base, formData);
  const denied = readDenied(base, formData);
  if (!scopes || !denied) return fail(MATRIX_INVALID);
  const { data, error } = await context.supabase
    .from("custom_roles")
    .update({ name: name.value, scopes, denied })
    .eq("organization_id", orgId)
    .eq("id", roleId)
    .select("id");
  if (error) return fail(saveFailed(error, "לא הצלחנו לשמור את התפקיד. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateRoles(orgId);
  revalidatePath(customRolePath(orgId, roleId));
  return { ok: true, message: "התפקיד נשמר." };
}

export async function deleteCustomRoleAction(orgId: string, roleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, roleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("custom_roles").delete().eq("organization_id", orgId).eq("id", roleId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את התפקיד. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateRoles(orgId);
  return ok();
}

export async function setMemberCustomRoleAction(orgId: string, userId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, userId);
  if (!context.ok) return context;
  const raw = String(formData.get("custom_role_id") ?? "");
  const roleId = raw === "" ? null : raw;
  if (roleId !== null) {
    const check = await actionContext(orgId, roleId);
    if (!check.ok) return check;
  }
  const { error } = await context.supabase.rpc("set_member_custom_role", { p_org: orgId, p_user: userId, p_role: roleId });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."));
  revalidatePath(memberCustomRolePath(orgId, userId));
  revalidatePath(paths.settingsUsers(orgId));
  return { ok: true, message: roleId ? "התפקיד המותאם נשמר." : "התפקיד המותאם הוסר." };
}
