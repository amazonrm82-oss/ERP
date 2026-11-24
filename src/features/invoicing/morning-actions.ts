"use server";

import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { encryptSecret, SecretError } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { actionContext } from "@/lib/action-context";
import type { Database } from "@/lib/database.types";
import { fail, invalid, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { pick } from "@/lib/validation";

import { MORNING_OFF } from "./morning-texts";
import { invoicingSettingsPath } from "./paths";
import { getInvoicingAccess } from "./queries";
import { createMorningInvoiceProvider, forgetMorningToken, MORNING_PROVIDER } from "./providers/morning";
import { morningBase } from "./providers/morning-env";
import { invoiceKeyPlain, invoiceSecretContext } from "./providers/source-server";
import { runMorningConnectionTest } from "./test-server";

// DOC-06 (owner, 23 November 2026): an owner or admin connects the business's own Morning account with its API key (id +
// secret). On our server, under the person's own session: the try is counted first (review M3, 5 per person and per business
// in 10 minutes, public.invoice_provider_connect_try), then Morning is asked for a token and for the business the key belongs
// to; only then is the key encrypted (INT-02, PROVIDER_SECRETS_KEY) and handed to public.invoice_provider_secret_set as an
// envelope with the account's ref (a SHA-256 of the environment and Morning's business id). No service key on this path. The
// key is never logged, returned or kept anywhere but in that envelope; the form never shows it again.

// the shape only: Morning's own check decides whether the key is good
const keySchema = z.object({
  morning_id: z.string().trim().min(1, "יש להזין את מזהה המפתח.").max(200, "המזהה ארוך מדי.").regex(/^[\x21-\x7e]+$/, "המזהה לא תקין."),
  morning_secret: z.string().trim().min(1, "יש להזין את הסוד של המפתח.").max(500, "הסוד ארוך מדי.").regex(/^[\x21-\x7e]+$/, "הסוד לא תקין."),
});

const UNAVAILABLE = "החיבור ל-Morning לא זמין כרגע.";
const KEY_REFUSED = "Morning לא אישר את המפתח. בדקו את המזהה והסוד בהגדרות המפתחות ב-Morning, ושלחשבון יש מינוי עם גישה ל-API, ונסו שוב.";
const NOT_REACHED = "לא הצלחנו להגיע ל-Morning. נסו שוב בעוד כמה דקות.";
const NO_ENCRYPTION = "שמירת מפתחות לא מוגדרת בשרת. פנו לתמיכה.";
const TOO_MANY = "נסו שוב בעוד כמה דקות.";

async function morningOffered(supabase: SupabaseClient<Database>) {
  const { data, error } = await supabase.rpc("invoice_provider_offered", { p_provider: MORNING_PROVIDER });
  return !error && data === true;
}

export async function connectMorningAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  // nothing is sent to Morning for someone who may not connect (the database decides again)
  const access = await getInvoicingAccess(orgId);
  if (access.offered !== MORNING_PROVIDER) return fail(UNAVAILABLE);
  if (!access.canManage) return fail(NOT_FOUND_OR_FORBIDDEN);
  const parsed = keySchema.safeParse(pick(formData, ["morning_id", "morning_secret"]));
  // never echo the key back into the form
  if (!parsed.success) return invalid(parsed.error);
  const base = morningBase();
  if (!base.ok) {
    await serverLog("warn", "invoicing.morning_refused", { org_id: orgId, reason: base.code });
    return fail(UNAVAILABLE);
  }
  if (!(await morningOffered(context.supabase))) return fail(MORNING_OFF);
  const key = currentSecretKey();
  if (!key) {
    await serverLog("error", "invoicing.morning_no_secret_key", { org_id: orgId });
    return fail(NO_ENCRYPTION);
  }
  // review M3: the try is counted BEFORE Morning is asked
  const counted = await context.supabase.rpc("invoice_provider_connect_try", { p_org: orgId });
  if (counted.error) {
    return fail(counted.error.hint === "invoice:connect_rate" ? TOO_MANY : dbErrorMessage(counted.error));
  }
  const credentials = { id: parsed.data.morning_id, secret: parsed.data.morning_secret };
  const cacheKey = createHash("sha256").update(`connect:${orgId}:${randomUUID()}`, "utf8").digest("hex");
  const provider = createMorningInvoiceProvider({ base: base.base, environment: base.environment, credentials, expectedAccountRef: null, cacheKey });
  let account: Awaited<ReturnType<typeof provider.account>>;
  try {
    account = await provider.account();
  } catch {
    await serverLog("warn", "invoicing.morning_connect_failed", { org_id: orgId, code: "unreachable" });
    return fail(NOT_REACHED);
  } finally {
    // review L3: the check's token is not kept
    forgetMorningToken(cacheKey);
  }
  if (!account.ok) {
    await serverLog("warn", "invoicing.morning_connect_failed", { org_id: orgId, code: account.code });
    return fail(account.kind === "auth" ? KEY_REFUSED : NOT_REACHED);
  }
  let envelope: string;
  try {
    envelope = encryptSecret(invoiceKeyPlain(credentials), key, invoiceSecretContext(orgId, MORNING_PROVIDER, base.environment, account.accountRef));
  } catch (error) {
    await serverLog("error", "invoicing.morning_encrypt_failed", { org_id: orgId, code: error instanceof SecretError ? error.code : "error" });
    return fail(NO_ENCRYPTION);
  }
  const { error } = await context.supabase.rpc("invoice_provider_secret_set", {
    p_org: orgId,
    p_provider: MORNING_PROVIDER,
    p_ciphertext: envelope,
    p_key_version: key.version,
    p_account_ref: account.accountRef,
    p_environment: base.environment,
  });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(invoicingSettingsPath(orgId));
  return { ok: true, message: "העסק מחובר ל-Morning. המפתח נשמר מוצפן ולא יוצג שוב." };
}

const TEST_TEXT: Record<string, string> = {
  key_refused: KEY_REFUSED,
  token_refused: KEY_REFUSED,
  forbidden: KEY_REFUSED,
  account_mismatch: "המפתח שייך לחשבון Morning אחר מזה שחובר. חברו שוב עם המפתח של החשבון הנכון.",
  secret_unreadable: "המפתח השמור לא נקרא. חברו שוב עם המפתח.",
  key_version: "המפתח השמור לא נקרא. חברו שוב עם המפתח.",
  environment: "המפתח נשמר לסביבה אחרת של Morning. חברו שוב עם המפתח.",
  no_key: "אין מפתח שמור. חברו את העסק עם המפתח.",
  refused_no_secret: "אין מפתח שמור. חברו את העסק עם המפתח.",
  refused_switched_off: MORNING_OFF,
  refused_not_connected: "העסק לא מחובר ל-Morning.",
  refused_read_only: "העסק במצב קריאה בלבד.",
  refused_feature: "מסמכים לא כלולים בחבילה.",
  refused_rate: TOO_MANY,
  changed: "המפתח הוחלף בזמן הבדיקה. נסו שוב.",
  expired: "הבדיקה לקחה יותר מדי זמן. נסו שוב.",
};

/**
 * DOC-06 "בדיקת חיבור" (owner (481) ב): the stored key checked against Morning. The person's own session is checked first
 * (an active owner or admin who reads the business's invoicing settings under RLS); only then does the server-only file run
 * the test with the service key (src/features/invoicing/test-server.ts).
 */
export async function testMorningConnectionAction(orgId: string): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const access = await getInvoicingAccess(orgId);
  if (access.offered !== MORNING_PROVIDER || !access.canManage) return fail(NOT_FOUND_OR_FORBIDDEN);
  const { data, error } = await context.supabase.from("invoice_provider_settings").select("id").eq("organization_id", orgId).eq("provider", MORNING_PROVIDER);
  if (error) return fail(dbErrorMessage(error));
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  const outcome = await runMorningConnectionTest(orgId, context.user.id);
  revalidatePath(invoicingSettingsPath(orgId));
  if (outcome.ok) return { ok: true, message: "החיבור ל-Morning עובד." };
  await serverLog("info", "invoicing.morning_test_failed", { org_id: orgId, code: outcome.code });
  return fail(TEST_TEXT[outcome.code] ?? NOT_REACHED);
}
