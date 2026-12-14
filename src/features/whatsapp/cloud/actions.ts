"use server";

import { revalidatePath } from "next/cache";

import { encryptSecret } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { integrationsSettingsPath } from "@/features/integrations/paths";
import { withTimeout } from "@/features/meta-leads/timeout";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { whatsappSettingsPath } from "./paths";
import { connectNumberSchema, tokenSchema } from "./schema";
import { whatsappCloudProvider } from "./select";
import type { CloudErrorCode, WhatsAppCloudProvider } from "./types";

/**
 * WA-02: the WhatsApp settings screen's actions, all with the user's own session (owners and admins; RLS and the
 * database's triggers decide). The access token is checked with the provider, encrypted here (INT-02) and handed to
 * public.integration_secret_set as an envelope bound to the business, the connection and the phone number id; it is never
 * written to a log, never put back into a form's values and never read again by this screen.
 */

const SECRET_FIELDS = ["token", "password"];
const values = (formData: FormData) => formValues(formData, SECRET_FIELDS);

const NO_KEY = "מפתח ההצפנה של המערכת עוד לא הוגדר, ולכן אי אפשר לשמור את הטוקן. פנו לתמיכה.";
const NO_PROVIDER = "החיבור ל-WhatsApp עוד לא הופעל במערכת. נעדכן כשיהיה אפשר לחבר מספר.";
const NUMBER_TAKEN = "המספר הזה כבר מחובר לעסק במקסוז.";

function providerMessage(code: CloudErrorCode): string {
  if (code === "token_invalid") return "WhatsApp לא קיבלה את הטוקן למספר הזה. העתיקו טוקן חדש ונסו שוב.";
  if (code === "not_found") return "לא מצאנו את המספר ב-WhatsApp. בדקו את מזהה מספר הטלפון.";
  return "WhatsApp לא ענתה כרגע. נסו שוב בעוד כמה דקות.";
}

function revalidateWhatsApp(orgId: string) {
  revalidatePath(whatsappSettingsPath(orgId));
  revalidatePath(integrationsSettingsPath(orgId));
}

type Supabase = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>["supabase"];

/** Owners and admins only, asked before a token is sent to the provider (the database refuses others anyway). */
async function isOwnerOrAdmin(supabase: Supabase, orgId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from("memberships").select("role, status").eq("organization_id", orgId).eq("user_id", userId);
  if (error) return false;
  const row = data[0];
  return row !== undefined && row.status === "active" && (row.role === "owner" || row.role === "admin");
}

function checkNumberWithin(provider: WhatsAppCloudProvider, phoneNumberId: string, token: string) {
  return withTimeout(provider.checkNumber(phoneNumberId, token), { ok: false as const, code: "unavailable" as const });
}

async function storeToken(supabase: Supabase, orgId: string, integrationId: string, phoneNumberId: string, token: string): Promise<string | null> {
  const key = currentSecretKey();
  if (!key) return NO_KEY;
  const envelope = encryptSecret(token, key, { organizationId: orgId, integrationId, externalId: phoneNumberId });
  const { error } = await supabase.rpc("integration_secret_set", {
    p_org: orgId,
    p_integration: integrationId,
    p_ciphertext: envelope,
    p_key_version: key.version,
  });
  if (!error) return null;
  // the number is live in another business (one live connection per number)
  return error.code === "23505" ? NUMBER_TAKEN : dbErrorMessage(error);
}

/** Connects a number: checks the token with the provider, makes the connection and stores the token encrypted. */
export async function connectNumberAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = connectNumberSchema.safeParse(pick(formData, ["phone_number_id", "waba_id", "name", "token"]));
  if (!parsed.success) return { ...invalid(parsed.error, formData), values: values(formData) };
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!currentSecretKey()) return fail(NO_KEY, { values: values(formData) });
  const provider = whatsappCloudProvider();
  if (!provider) return fail(NO_PROVIDER, { values: values(formData) });
  const { phone_number_id: phoneNumberId, waba_id: wabaId, name, token } = parsed.data;
  const check = await checkNumberWithin(provider, phoneNumberId, token);
  if (!check.ok) return fail(providerMessage(check.code), { values: values(formData) });

  const config = { ...(wabaId ? { waba_id: wabaId } : {}), ...(check.displayPhone ? { display_phone: check.displayPhone } : {}) };
  const { data, error } = await supabase
    .from("integrations")
    .insert({ organization_id: orgId, provider: "whatsapp_cloud", external_id: phoneNumberId, name, config })
    .select("id");
  if (error) {
    const message = error.code === "23505" ? "המספר הזה כבר מחובר לעסק." : dbErrorMessage(error, "לא הצלחנו לחבר את המספר. נסו שוב.");
    return fail(message, { values: values(formData) });
  }
  const integrationId = data[0]?.id;
  if (!integrationId) return fail(NOT_FOUND_OR_FORBIDDEN);
  const problem = await storeToken(supabase, orgId, integrationId, phoneNumberId, token);
  if (problem) {
    // a connection without its token would only wait: removed again
    await supabase.from("integrations").delete().eq("organization_id", orgId).eq("id", integrationId);
    return fail(problem, { values: values(formData) });
  }
  revalidateWhatsApp(orgId);
  return { ok: true, message: "המספר חובר. הודעות שיגיעו אליו יופיעו ברשומה של הלקוח, ומספר חדש ייכנס כליד." };
}

/** Replaces a number's token (an expired or revoked one); the connection becomes connected again. */
export async function replaceTokenAction(orgId: string, integrationId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const parsed = tokenSchema.safeParse(pick(formData, ["token"]));
  if (!parsed.success) return { ...invalid(parsed.error), values: {} };
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!currentSecretKey()) return fail(NO_KEY);
  const provider = whatsappCloudProvider();
  if (!provider) return fail(NO_PROVIDER);
  const { data, error } = await supabase
    .from("integrations")
    .select("id, external_id")
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .eq("provider", "whatsapp_cloud");
  if (error) return fail(dbErrorMessage(error));
  const row = data[0];
  if (!row?.external_id) return fail(NOT_FOUND_OR_FORBIDDEN);
  const check = await checkNumberWithin(provider, row.external_id, parsed.data.token);
  if (!check.ok) return fail(providerMessage(check.code));
  const problem = await storeToken(supabase, orgId, row.id, row.external_id, parsed.data.token);
  if (problem) return fail(problem);
  revalidateWhatsApp(orgId);
  return { ok: true, message: "הטוקן החדש נשמר." };
}

/** Switches a number off (no new messages are taken) or on again (only while a token is stored). */
export async function setNumberStatusAction(orgId: string, integrationId: string, connected: boolean): Promise<ActionResult> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("integrations")
    .update({ status: connected ? "connected" : "disconnected" })
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .eq("provider", "whatsapp_cloud")
    .select("id");
  if (error) return fail(error.code === "23505" ? NUMBER_TAKEN : dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateWhatsApp(orgId);
  return ok();
}

/** Removes a number's connection and its token. Messages that came in stay on their records. */
export async function deleteNumberAction(orgId: string, integrationId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("integrations")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .eq("provider", "whatsapp_cloud")
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateWhatsApp(orgId);
  return ok();
}
