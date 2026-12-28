import "server-only";

import { cache } from "react";

import { requireUser } from "@/lib/auth";
import type { MembershipRole } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { asRoleScopes, type BaseRole, type RoleScopes } from "./matrix";

export type CustomRole = { id: string; name: string; baseRole: BaseRole; scopes: RoleScopes; denied: string[] };

/** PRM-03: the business's custom roles, by name (every member reads them; RLS decides). */
export const listCustomRoles = cache(async (orgId: string): Promise<CustomRole[]> => {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("custom_roles")
        .select("id, name, base_role, scopes, denied")
        .eq("organization_id", orgId)
        .order("name", { ascending: true })
        .order("id", { ascending: true }),
      "custom roles",
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    baseRole: row.base_role as BaseRole,
    scopes: asRoleScopes(row.scopes),
    denied: row.denied,
  }));
});

/** user id -> custom role id, for the members who hold one. */
export const listMemberCustomRoles = cache(async (orgId: string): Promise<Map<string, string>> => {
  const supabase = await createClient();
  const rows =
    must(
      await supabase.from("memberships").select("user_id, custom_role_id").eq("organization_id", orgId).not("custom_role_id", "is", null),
      "member custom roles",
    ) ?? [];
  return new Map(rows.filter((row) => row.custom_role_id).map((row) => [row.user_id, row.custom_role_id as string]));
});

/**
 * Who manages custom roles (= app.can_manage_roles): the owner, or an admin who holds no custom role. The database
 * judges again on every write.
 */
export function canManageRoles(role: MembershipRole | null, myCustomRoleId: string | null): boolean {
  return role === "owner" || (role === "admin" && myCustomRoleId === null);
}

/**
 * The PRM-01 keys the signed-in person's custom role takes away in this business (= app.role_denies), read with their own
 * session: their membership row and the business's custom roles, which members read. For the screens only (a manager by
 * role whose role denies `mass_send` sees "no access"); the database judges every action again. An owner never holds one.
 */
export const getMyDeniedPermissions = cache(async (orgId: string): Promise<string[]> => {
  const user = await requireUser();
  const supabase = await createClient();
  const membership = must(
    await supabase.from("memberships").select("role, custom_role_id, status").eq("organization_id", orgId).eq("user_id", user.id).maybeSingle(),
    "my membership",
  );
  if (!membership || membership.status !== "active" || membership.role === "owner" || !membership.custom_role_id) return [];
  const role = must(
    await supabase.from("custom_roles").select("denied").eq("organization_id", orgId).eq("id", membership.custom_role_id).maybeSingle(),
    "my custom role",
  );
  return role?.denied ?? [];
});
