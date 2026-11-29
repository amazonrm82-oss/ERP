import "server-only";

import { cache } from "react";

import { orgHasFeature } from "@/features/settings/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { Branch, BranchOption } from "./model";

/**
 * BRN-01: the business's branches, by name (every member reads them; RLS decides). Memoized per request (FXC-09): a
 * page, its filter and its table cells ask for it several times.
 */
export const listBranches = cache(async (orgId: string): Promise<Branch[]> => {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("branches")
        .select("id, name, address, phone, working_hours, contact_user_id, is_active")
        .eq("organization_id", orgId)
        .order("name", { ascending: true })
        .order("id", { ascending: true }),
      "branches",
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    address: row.address,
    phone: row.phone,
    workingHours: row.working_hours,
    contactUserId: row.contact_user_id,
    isActive: row.is_active,
  }));
});

/** The branches as choices (hidden ones too: records may still hold them). */
export async function listBranchOptions(orgId: string): Promise<BranchOption[]> {
  return (await listBranches(orgId)).map((branch) => ({ id: branch.id, name: branch.name, isActive: branch.isActive }));
}

/**
 * What a record form needs: `options` (every branch, for names), and `pick` = the form shows the field (the plan holds
 * `branches` and the business has an active branch). Without the key a stored branch is still shown, never set.
 */
export type BranchPicker = { pick: boolean; options: BranchOption[] };

export const getBranchPicker = cache(async (orgId: string): Promise<BranchPicker> => {
  const [inPlan, options] = await Promise.all([orgHasFeature(orgId, "branches"), listBranchOptions(orgId)]);
  return { pick: inPlan && options.some((option) => option.isActive), options };
});

/** The members' default branches: user id -> branch id. */
export async function listMemberDefaultBranches(orgId: string): Promise<Map<string, string>> {
  const supabase = await createClient();
  const rows =
    must(await supabase.from("member_default_branches").select("user_id, branch_id").eq("organization_id", orgId), "member default branches") ?? [];
  return new Map(rows.map((row) => [row.user_id, row.branch_id]));
}
