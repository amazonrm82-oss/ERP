"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { encryptSecret } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { integrationsSettingsPath } from "@/features/integrations/paths";
import { withTimeout } from "@/features/meta-leads/timeout";
import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { AD_PROVIDER_OF } from "./model";
import { adPlatformsSettingsPath } from "./paths";
import { adsProvider } from "./providers/select";
import { connectAccountSchema, mappingSchema } from "./schema";

/**
 * ADS-02 .. ADS-04: the ad platforms screen's actions, all with the user's own session (owners and admins; RLS and the
 * database's triggers decide). An account's token is checked with the provider, encrypted here (INT-02) and handed to
 * public.integration_secret_set bound to the business, the connection and the account id; never logged, never put back
 * into a form and never read again by this screen.
 */

const SECRET_FIELDS = ["token", "password"];
const values = (formData: FormData) => formValues(formData, SECRET_FIELDS);

const NO_KEY = "מפתח ההצפנה של המערכת עוד לא הוגדר, ולכן אי אפשר לשמור את הטוקן. פנו לתמיכה.";
const NO_PROVIDER = "החיבור לפלטפורמות הפרסום עוד לא הופעל במערכת. נעדכן כשיהיה אפשר לחבר חשבון.";
const ADMINS_ONLY = "את הדיווח לפלטפורמות הפרסום מנהלים בעלי העסק ומנהלי המערכת, בעסק שאינו במצב קריאה בלבד.";

function revalidateAds(orgId: string) {
  revalidatePath(adPlatformsSettingsPath(orgId));
  revalidatePath(integrationsSettingsPath(orgId));
}

/** Switches sending conversion events, or pulling the daily spend, on or off. */
export async function setAdSwitchAction(orgId: string, which: "conversions" | "spend", on: boolean, _prev: FormState, _formData: FormData): Promise<FormState> {
  void _prev;
  void _formData;
  if (!validArg(booleanArg, on) || (which !== "conversions" && which !== "spend")) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { supabase } = context;
  const change = which === "conversions" ? { conversions_on: on } : { spend_on: on };
  const update = async () => supabase.from("ad_platform_settings").update(change).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && (result.data?.length ?? 0) === 0) {
    const inserted = await supabase.from("ad_platform_settings").insert({ organization_id: orgId, ...change }).select("id");
    if (inserted.error?.code === "23505") result = await update();
    else result = inserted;
  }
  if (result.error) return fail(result.error.code === "42501" ? ADMINS_ONLY : dbErrorMessage(result.error));
  if ((result.data?.length ?? 0) === 0) return fail(ADMINS_ONLY);
  revalidateAds(orgId);
  return { ok: true, message: on ? "הופעל." : "כובה." };
}

const STATUS_IDS = z.array(z.string().uuid()).max(50);

/** Owner (793) ג: the lead statuses the report counts as relevant (none = the default rule). The database checks each
 * is a status of this business (hint ads:relevant_status). */
export async function setAdRelevantStatusesAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = STATUS_IDS.safeParse([...new Set(formData.getAll("status_id").map(String))]);
  if (!parsed.success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { supabase } = context;
  const change = { relevant_status_ids: parsed.data };
  const update = async () => supabase.from("ad_platform_settings").update(change).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && (result.data?.length ?? 0) === 0) {
    const inserted = await supabase.from("ad_platform_settings").insert({ organization_id: orgId, ...change }).select("id");
    if (inserted.error?.code === "23505") result = await update();
    else result = inserted;
  }
  if (result.error) return fail(result.error.code === "42501" ? ADMINS_ONLY : dbErrorMessage(result.error));
  if ((result.data?.length ?? 0) === 0) return fail(ADMINS_ONLY);
  revalidateAds(orgId);
  return { ok: true, message: parsed.data.length === 0 ? "נשמר. הדוח סופר לפי ברירת המחדל." : "נשמר." };
}

/** Connects an ad account: checks the token with the provider, makes the connection and stores the token encrypted. */
export async function connectAdAccountAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = connectAccountSchema.safeParse(pick(formData, ["platform", "account_id", "name", "token"]));
  if (!parsed.success) return { ...invalid(parsed.error, formData), values: values(formData) };
  const key = currentSecretKey();
  if (!key) return fail(NO_KEY, { values: values(formData) });
  const provider = adsProvider();
  if (!provider) return fail(NO_PROVIDER, { values: values(formData) });
  const { supabase } = context;
  // owners and admins of a writable business only, 5 tries per person in 10 minutes, judged BEFORE the provider is asked
  const counted = await supabase.rpc("ad_account_connect_try", { p_org: orgId });
  if (counted.error) {
    return fail(counted.error.code === "42501" ? ADMINS_ONLY : dbErrorMessage(counted.error), { values: values(formData) });
  }
  const { platform, account_id: accountId, name, token } = parsed.data;
  const check = await withTimeout(provider.checkAccount(platform, accountId, token), { ok: false as const, code: "unavailable" as const });
  if (!check.ok) {
    const message =
      check.code === "token_invalid"
        ? "הפלטפורמה לא קיבלה את הטוקן לחשבון הזה. העתיקו טוקן חדש ונסו שוב."
        : check.code === "not_found"
          ? "לא מצאנו את החשבון. בדקו את המזהה."
          : "הפלטפורמה לא ענתה כרגע. נסו שוב בעוד כמה דקות.";
    return fail(message, { values: values(formData) });
  }
  const { data, error } = await supabase
    .from("integrations")
    .insert({ organization_id: orgId, provider: AD_PROVIDER_OF[platform], external_id: accountId, name })
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לחבר את החשבון. נסו שוב."), { values: values(formData) });
  const integrationId = data[0]?.id;
  if (!integrationId) return fail(NOT_FOUND_OR_FORBIDDEN);
  const envelope = encryptSecret(token, key, { organizationId: orgId, integrationId, externalId: accountId });
  const stored = await supabase.rpc("integration_secret_set", { p_org: orgId, p_integration: integrationId, p_ciphertext: envelope, p_key_version: key.version });
  if (stored.error) {
    // a connection without its token would only wait: removed again
    await supabase.from("integrations").delete().eq("organization_id", orgId).eq("id", integrationId);
    return fail(dbErrorMessage(stored.error), { values: values(formData) });
  }
  revalidateAds(orgId);
  return { ok: true, message: "החשבון חובר." };
}

/** Removes an ad account's connection and its token. Pulled spend stays; queued events of the platform stop. */
export async function deleteAdAccountAction(orgId: string, integrationId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("integrations")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .in("provider", ["meta_ads", "google_ads"])
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAds(orgId);
  return ok();
}

export async function addAdMappingAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = mappingSchema.safeParse(pick(formData, ["platform", "trigger_kind", "target", "event_name"]));
  if (!parsed.success) return { ...invalid(parsed.error, formData), values: values(formData) };
  const { platform, trigger_kind: kind, target, event_name: eventName } = parsed.data;
  const { error } = await context.supabase.from("ad_event_mappings").insert({
    organization_id: orgId,
    platform,
    trigger_kind: kind,
    status_id: kind === "lead_status" ? (target ?? null) : null,
    stage_id: kind === "deal_stage" ? (target ?? null) : null,
    event_name: eventName,
  });
  if (error) {
    const message = error.code === "23505" ? "כבר יש מיפוי כזה לפלטפורמה הזו." : error.code === "42501" ? ADMINS_ONLY : dbErrorMessage(error);
    return fail(message, { values: values(formData) });
  }
  revalidateAds(orgId);
  return { ok: true, message: "המיפוי נשמר." };
}

export async function setAdMappingActiveAction(orgId: string, mappingId: string, active: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, mappingId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("ad_event_mappings")
    .update({ is_active: active })
    .eq("organization_id", orgId)
    .eq("id", mappingId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAds(orgId);
  return ok();
}

export async function deleteAdMappingAction(orgId: string, mappingId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, mappingId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("ad_event_mappings").delete().eq("organization_id", orgId).eq("id", mappingId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAds(orgId);
  return ok();
}
