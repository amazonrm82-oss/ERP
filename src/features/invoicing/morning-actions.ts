"use server";

import { createHash } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { encryptSecret, SecretError } from "@/features/integrations/crypto";
import { currentSecretKey } from "@/features/integrations/keys-server";
import { actionContext } from "@/lib/action-context";
import { fail, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { pick } from "@/lib/validation";

import { invoicingSettingsPath } from "./paths";
import { getInvoicingAccess } from "./queries";
import { createMorningInvoiceProvider, MORNING_PROVIDER } from "./providers/morning";
import { morningBase } from "./providers/morning-env";
import { invoiceKeyPlain, invoiceSecretContext } from "./providers/source-server";

// DOC-06 (owner, 23 November 2026): an owner or admin connects the business's own Morning account with its API key (id +
// secret). On our server, under the person's own session: Morning is asked for a token and for the business the key belongs
// to; only then is the key encrypted (INT-02, PROVIDER_SECRETS_KEY) and handed to public.invoice_provider_secret_set as an
// envelope with the account's ref (a SHA-256 of Morning's business id). No service key. The key is never logged, returned
// or kept anywhere but in that envelope; the form never shows it again.

// the shape only: Morning's own check decides whether the key is good
const keySchema = z.object({
  morning_id: z.string().trim().min(1, "יש להזין את מזהה המפתח.").max(200, "המזהה ארוך מדי.").regex(/^[\x21-\x7e]+$/, "המזהה לא תקין."),
  morning_secret: z.string().trim().min(1, "יש להזין את הסוד של המפתח.").max(500, "הסוד ארוך מדי.").regex(/^[\x21-\x7e]+$/, "הסוד לא תקין."),
});

const UNAVAILABLE = "החיבור ל-Morning לא זמין כרגע.";
const KEY_REFUSED = "Morning לא אישר את המפתח. בדקו את המזהה והסוד בהגדרות המפתחות ב-Morning ונסו שוב.";
const NOT_REACHED = "לא הצלחנו להגיע ל-Morning. נסו שוב בעוד כמה דקות.";
const NO_ENCRYPTION = "שמירת מפתחות לא מוגדרת בשרת. פנו לתמיכה.";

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
  const key = currentSecretKey();
  if (!key) {
    await serverLog("error", "invoicing.morning_no_secret_key", { org_id: orgId });
    return fail(NO_ENCRYPTION);
  }
  const credentials = { id: parsed.data.morning_id, secret: parsed.data.morning_secret };
  const provider = createMorningInvoiceProvider({
    base: base.base,
    credentials,
    expectedAccountRef: null,
    // a throwaway cache entry for this check (not the worker's)
    cacheKey: createHash("sha256").update(`connect:${orgId}:${Date.now()}:${Math.random()}`, "utf8").digest("hex"),
  });
  let account: Awaited<ReturnType<typeof provider.account>>;
  try {
    account = await provider.account();
  } catch {
    await serverLog("warn", "invoicing.morning_connect_failed", { org_id: orgId, code: "unreachable" });
    return fail(NOT_REACHED);
  }
  if (!account.ok) {
    await serverLog("warn", "invoicing.morning_connect_failed", { org_id: orgId, code: account.code });
    return fail(account.kind === "auth" ? KEY_REFUSED : NOT_REACHED);
  }
  let envelope: string;
  try {
    envelope = encryptSecret(invoiceKeyPlain(credentials), key, invoiceSecretContext(orgId, MORNING_PROVIDER, account.accountRef));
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
  });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(invoicingSettingsPath(orgId));
  return { ok: true, message: "העסק מחובר ל-Morning. המפתח נשמר מוצפן ולא יוצג שוב." };
}
