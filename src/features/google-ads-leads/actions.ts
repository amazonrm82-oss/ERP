"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { adLeadsSettingsPath } from "@/features/ad-leads/paths";
import { isOwnerOrAdmin } from "@/features/ad-leads/owner-check";
import { encryptSecret } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { integrationsSettingsPath } from "@/features/integrations/paths";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { siteOrigin } from "@/lib/site-origin";
import { pick } from "@/lib/validation";

import { googleLeadsEnabled } from "./enabled";
import { HOOK, newGoogleKey } from "./key";
import { googleLeadsWebhookPath } from "./paths";

/**
 * CAP-13 (owner (818) א): the Google Ads settings' actions, with the user's own session (owners and admins; RLS and the
 * database's triggers decide). The webhook key is made HERE, encrypted (INT-02) and handed to integration_secret_set as an
 * envelope; it is answered once, to be pasted into Google Ads, and never read back by any screen.
 */

export type GoogleKeyShown = { url: string; key: string };

/** review M1: until the owner switches Google Ads leads on in Vercel */
const GOOGLE_NOT_YET = "החיבור ל-Google Ads עדיין לא זמין. נעדכן כשיהיה אפשר להתחבר.";
const NO_KEY = "מפתח ההצפנה של המערכת עוד לא הוגדר, ולכן אי אפשר ליצור מפתח לחיבור. פנו לתמיכה.";
const nameSchema = z.object({ name: z.string().trim().min(1, "יש לתת שם לחיבור.").max(120, "עד 120 תווים.") });

function revalidateAll(orgId: string) {
  revalidatePath(adLeadsSettingsPath(orgId));
  revalidatePath(integrationsSettingsPath(orgId));
}

type Supabase = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>["supabase"];

async function storeNewKey(supabase: Supabase, orgId: string, integrationId: string, hook: string): Promise<{ key: string } | { problem: string }> {
  const secretKey = currentSecretKey();
  if (!secretKey) return { problem: NO_KEY };
  const key = newGoogleKey();
  // the additional data binds business, connection and hook
  const envelope = encryptSecret(key, secretKey, { organizationId: orgId, integrationId, externalId: hook });
  const { error } = await supabase.rpc("integration_secret_set", { p_org: orgId, p_integration: integrationId, p_ciphertext: envelope, p_key_version: secretKey.version });
  return error ? { problem: dbErrorMessage(error) } : { key };
}

/** Connects Google Ads: makes the connection (the hook is the database's) and a new key, answered once. */
export async function connectGoogleLeadsAction(orgId: string, _prev: FormState<GoogleKeyShown>, formData: FormData): Promise<FormState<GoogleKeyShown>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  if (!googleLeadsEnabled()) return fail(GOOGLE_NOT_YET, { values: formValues(formData) });
  const parsed = nameSchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!currentSecretKey()) return fail(NO_KEY, { values: formValues(formData) });
  const { data, error } = await supabase
    .from("integrations")
    .insert({ organization_id: orgId, provider: "google_ads_leads", name: parsed.data.name })
    .select("id, external_id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו ליצור את החיבור. נסו שוב."), { values: formValues(formData) });
  const row = data[0];
  if (!row?.id || !row.external_id || !HOOK.test(row.external_id)) return fail(NOT_FOUND_OR_FORBIDDEN);
  const stored = await storeNewKey(supabase, orgId, row.id, row.external_id);
  if ("problem" in stored) {
    // a connection without its key would only wait: removed again
    await supabase.from("integrations").delete().eq("organization_id", orgId).eq("id", row.id);
    return fail(stored.problem, { values: formValues(formData) });
  }
  revalidateAll(orgId);
  const url = `${await siteOrigin()}${googleLeadsWebhookPath(row.external_id)}`;
  return { ok: true, data: { url, key: stored.key }, message: "החיבור נוצר. העתיקו עכשיו את הכתובת ואת המפתח ל-Google Ads: המפתח לא יוצג שוב." };
}

/** A new key for the connection (the old one stops working at once); answered once. */
export async function replaceGoogleKeyAction(orgId: string, integrationId: string): Promise<FormState<GoogleKeyShown>> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!googleLeadsEnabled()) return fail(GOOGLE_NOT_YET);
  if (!currentSecretKey()) return fail(NO_KEY);
  const { data, error } = await supabase
    .from("integrations")
    .select("id, external_id")
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .eq("provider", "google_ads_leads");
  if (error) return fail(dbErrorMessage(error));
  const row = data[0];
  if (!row?.external_id || !HOOK.test(row.external_id)) return fail(NOT_FOUND_OR_FORBIDDEN);
  const stored = await storeNewKey(supabase, orgId, row.id, row.external_id);
  if ("problem" in stored) return fail(stored.problem);
  revalidateAll(orgId);
  const url = `${await siteOrigin()}${googleLeadsWebhookPath(row.external_id)}`;
  return { ok: true, data: { url, key: stored.key }, message: "נוצר מפתח חדש. הדביקו אותו ב-Google Ads במקום הקודם: הקודם כבר לא עובד, והחדש לא יוצג שוב." };
}
