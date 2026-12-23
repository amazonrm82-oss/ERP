"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { adLeadsSettingsPath } from "@/features/ad-leads/paths";
import { isOwnerOrAdmin } from "@/features/ad-leads/owner-check";
import { encryptSecret } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { integrationsSettingsPath } from "@/features/integrations/paths";
import { withTimeout } from "@/features/meta-leads/timeout";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { tiktokLeadsProvider } from "./provider/select";
import type { TiktokErrorCode } from "./provider/types";
import { tiktokTestMessage } from "./test-messages";
import { runTiktokConnectionTest } from "./test-server";

/**
 * CAP-13 (owner (818) א): the TikTok settings' actions, with the user's own session (owners and admins; RLS and the
 * database's triggers decide). The access token is checked with TikTok, encrypted here (INT-02) and handed to
 * integration_secret_set as an envelope; never logged, never put back into a form, never read again by this screen.
 */

const SECRET_FIELDS = ["token", "password"];
const values = (formData: FormData) => formValues(formData, SECRET_FIELDS);

const NO_KEY = "מפתח ההצפנה של המערכת עוד לא הוגדר, ולכן אי אפשר לשמור את הטוקן. פנו לתמיכה.";
const NO_PROVIDER = "החיבור ל-TikTok עוד לא הופעל במערכת. נעדכן כשיהיה אפשר לחבר חשבון.";

const tokenField = z
  .string()
  .trim()
  .min(20, "יש להדביק את טוקן הגישה של חשבון המפרסם.")
  .max(4000, "הטוקן ארוך מדי.")
  .regex(/^[\x21-\x7e]+$/, "הטוקן מכיל תווים לא צפויים. העתיקו אותו שוב.");
const connectSchema = z.object({
  advertiser_id: z.string().trim().regex(/^[0-9]{1,40}$/, "מזהה המפרסם הוא מספר, כפי שהוא מופיע ב-TikTok Ads Manager."),
  name: z.string().trim().min(1, "יש לתת שם לחיבור.").max(120, "עד 120 תווים."),
  token: tokenField,
});
const tokenSchema = z.object({ token: tokenField });

function providerMessage(code: TiktokErrorCode): string {
  if (code === "token_invalid") return "TikTok לא קיבלה את הטוקן. צרו טוקן חדש לחשבון המפרסם ונסו שוב.";
  if (code === "not_found") return "לא מצאנו את חשבון המפרסם ב-TikTok. בדקו את המזהה.";
  return "TikTok לא ענתה כרגע. נסו שוב בעוד כמה דקות.";
}

function revalidateAll(orgId: string) {
  revalidatePath(adLeadsSettingsPath(orgId));
  revalidatePath(integrationsSettingsPath(orgId));
}

type Supabase = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>["supabase"];

function checkWithin(provider: NonNullable<ReturnType<typeof tiktokLeadsProvider>>, advertiserId: string, token: string) {
  return withTimeout(provider.checkAdvertiser(advertiserId, token), { ok: false as const, code: "provider_unavailable" as const });
}

async function storeToken(supabase: Supabase, orgId: string, integrationId: string, advertiserId: string, token: string): Promise<string | null> {
  const key = currentSecretKey();
  if (!key) return NO_KEY;
  const envelope = encryptSecret(token, key, { organizationId: orgId, integrationId, externalId: advertiserId });
  const { error } = await supabase.rpc("integration_secret_set", { p_org: orgId, p_integration: integrationId, p_ciphertext: envelope, p_key_version: key.version });
  return error ? dbErrorMessage(error) : null;
}

/** Connects a TikTok advertiser: checks the token with TikTok, makes the connection and stores the token encrypted. */
export async function connectTiktokAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = connectSchema.safeParse(pick(formData, ["advertiser_id", "name", "token"]));
  if (!parsed.success) return { ...invalid(parsed.error, formData), values: values(formData) };
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!currentSecretKey()) return fail(NO_KEY, { values: values(formData) });
  const provider = tiktokLeadsProvider();
  if (!provider) return fail(NO_PROVIDER, { values: values(formData) });
  const { advertiser_id: advertiserId, name, token } = parsed.data;
  const check = await checkWithin(provider, advertiserId, token);
  if (!check.ok) return fail(providerMessage(check.code), { values: values(formData) });
  const { data, error } = await supabase
    .from("integrations")
    .insert({ organization_id: orgId, provider: "tiktok_leads", external_id: advertiserId, name })
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לחבר את החשבון. נסו שוב."), { values: values(formData) });
  const integrationId = data[0]?.id;
  if (!integrationId) return fail(NOT_FOUND_OR_FORBIDDEN);
  const problem = await storeToken(supabase, orgId, integrationId, advertiserId, token);
  if (problem) {
    await supabase.from("integrations").delete().eq("organization_id", orgId).eq("id", integrationId);
    return fail(problem, { values: values(formData) });
  }
  revalidateAll(orgId);
  return { ok: true, message: "החשבון חובר. כשהליד הראשון ממנו ייקלט, החיבור יאומת והספירות יוצגו כאן." };
}

/** Replaces the advertiser's token (an expired or revoked one). */
export async function replaceTiktokTokenAction(orgId: string, integrationId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const parsed = tokenSchema.safeParse(pick(formData, ["token"]));
  if (!parsed.success) return { ...invalid(parsed.error), values: {} };
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  if (!currentSecretKey()) return fail(NO_KEY);
  const provider = tiktokLeadsProvider();
  if (!provider) return fail(NO_PROVIDER);
  const { data, error } = await supabase
    .from("integrations")
    .select("id, external_id")
    .eq("organization_id", orgId)
    .eq("id", integrationId)
    .eq("provider", "tiktok_leads");
  if (error) return fail(dbErrorMessage(error));
  const row = data[0];
  if (!row?.external_id) return fail(NOT_FOUND_OR_FORBIDDEN);
  const check = await checkWithin(provider, row.external_id, parsed.data.token);
  if (!check.ok) return fail(providerMessage(check.code));
  const problem = await storeToken(supabase, orgId, row.id, row.external_id, parsed.data.token);
  if (problem) return fail(problem);
  revalidateAll(orgId);
  return { ok: true, message: "הטוקן החדש נשמר. הלידים שחיכו יימשכו בדקות הקרובות." };
}

/**
 * Owner (835) ב: "בדיקת חיבור" with the STORED token (INT-01's pattern). The person's own session is checked first (an active
 * owner or admin who reads this TikTok connection under RLS); only then does the server read and decrypt the token
 * (test-server.ts). 5 tests per connection in 10 minutes.
 */
export async function testTiktokConnectionAction(orgId: string, integrationId: string): Promise<FormState> {
  const context = await actionContext(orgId, integrationId);
  if (!context.ok) return context;
  const { supabase } = context;
  if (!(await isOwnerOrAdmin(supabase, orgId, context.user.id))) return fail(NOT_FOUND_OR_FORBIDDEN);
  const { data, error } = await supabase.from("integrations").select("id, provider").eq("organization_id", orgId).eq("id", integrationId);
  if (error) return fail(dbErrorMessage(error));
  if (data[0]?.provider !== "tiktok_leads") return fail(NOT_FOUND_OR_FORBIDDEN);
  const result = await runTiktokConnectionTest(orgId, integrationId, context.user.id);
  const message = tiktokTestMessage(result.outcome, result.retrySeconds);
  revalidateAll(orgId);
  return message.ok ? { ok: true, message: message.text } : fail(message.text);
}
