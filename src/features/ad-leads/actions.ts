"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { integrationsSettingsPath } from "@/features/integrations/paths";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { adLeadsSettingsPath } from "./paths";

/**
 * CAP-13 (owner (834) ב): where one Google Ads or TikTok connection's leads go, as Meta's per-form setting: a fixed person,
 * or the business's lead distribution (optionally within a team, with an optional person when nobody is free). Saved with
 * the user's own session through public.ad_lead_routing_set, which checks the role, the business and the people again.
 */

const uuidOrNull = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null), z.uuid({ error: "הבחירה אינה תקינה." }).nullable());
const routingSchema = z.object({
  assign_mode: z.enum(["owner", "round_robin"], { error: "יש לבחור למי הולך ליד חדש." }),
  owner_id: uuidOrNull,
  team_id: uuidOrNull,
});

export async function saveAdLeadRoutingAction(orgId: string, integrationId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const parsed = routingSchema.safeParse(pick(formData, ["assign_mode", "owner_id", "team_id"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  if (parsed.data.assign_mode === "owner" && parsed.data.owner_id === null) {
    const message = "יש לבחור מי מקבל את הלידים.";
    return fail(message, { fieldErrors: { owner_id: message }, values: formValues(formData) });
  }
  const { error } = await context.supabase.rpc("ad_lead_routing_set", {
    p_org: orgId,
    p_integration: integrationId,
    p_assign_mode: parsed.data.assign_mode,
    p_owner: parsed.data.owner_id,
    p_team: parsed.data.team_id,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  revalidatePath(adLeadsSettingsPath(orgId));
  revalidatePath(integrationsSettingsPath(orgId));
  return { ok: true, message: "ההגדרות נשמרו." };
}
