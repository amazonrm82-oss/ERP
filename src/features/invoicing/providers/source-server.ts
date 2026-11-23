import "server-only";

import { createHash } from "node:crypto";

import { decryptSecret, SecretError, type SecretContext } from "@/features/integrations/crypto";
import { secretKeyring } from "@/features/integrations/keys-server";
import { logEvent } from "@/lib/log";

import { createMorningInvoiceProvider, MORNING_PROVIDER, type MorningCredentials, type MorningInvoiceProvider } from "./morning";
import { morningBase } from "./morning-env";
import { invoiceProviderFor, invoiceProviderName } from "./select";
import { providerSource, type InvoiceProviderSource, type ProviderCredentials, type ProviderResult } from "./types";

type Env = Record<string, string | undefined>;

/**
 * DOC-06: the INT-02 context of a business's invoice provider key. The additional data binds the envelope to its business,
 * to the provider and to the account ref it was made with, so an envelope copied onto another business, or kept with a
 * changed account ref, never decrypts.
 */
export function invoiceSecretContext(organizationId: string, provider: string, environment: string, accountRef: string): SecretContext {
  // review M2: the environment too, so a sandbox key never opens in production (or the other way)
  return { organizationId, integrationId: `invoice-provider:${provider}:${environment}`, externalId: accountRef };
}

/** The plain key, as the connect action encrypts it: one JSON object, nothing else. */
export function invoiceKeyPlain(credentials: MorningCredentials): string {
  return JSON.stringify({ id: credentials.id, secret: credentials.secret });
}

function parseKey(plain: string): MorningCredentials | null {
  try {
    const value: unknown = JSON.parse(plain);
    if (typeof value !== "object" || value === null) return null;
    const { id, secret } = value as Record<string, unknown>;
    return typeof id === "string" && id !== "" && typeof secret === "string" && secret !== "" ? { id, secret } : null;
  } catch {
    return null;
  }
}

let refusalLogged = false;

/**
 * The worker's source of the provider this deployment offers: the fake as it is, or Morning made per job from the claim's
 * credentials (decrypted here, in memory, for this job only; the key is never logged, stored or returned). Null = no provider.
 */
export function invoiceProviderSourceFor(env: Env = process.env, keys = secretKeyring(env)): InvoiceProviderSource | null {
  const plain = invoiceProviderFor(env);
  if (plain) return providerSource(plain);
  if ((env.INVOICE_PROVIDER?.trim() ?? "").toLowerCase() === MORNING_PROVIDER) {
    const base = morningBase(env);
    if (!base.ok) {
      // one line per process: the owner asked for production to be refused with a clear line (owner, 23 November 2026)
      if (!refusalLogged) {
        refusalLogged = true;
        logEvent("warn", "invoicing.morning_refused", { reason: base.code });
      }
      return null;
    }
  }
  if (invoiceProviderName(env) !== MORNING_PROVIDER) return null;
  const base = morningBase(env);
  if (!base.ok) return null;
  return { name: MORNING_PROVIDER, connect: async (credentials) => morningFromCredentials(credentials, keys, env) };
}

/**
 * Morning made for ONE business from its stored credentials (the worker's claim, or "בדיקת חיבור"'s claim): decrypted here,
 * in memory, for this use only; the key is never logged, stored or returned. An auth failure when there is none, it does not
 * open, or it was made for another environment.
 */
export async function morningFromCredentials(
  credentials: ProviderCredentials | null,
  keys: Parameters<typeof decryptSecret>[1],
  env: Env = process.env,
): Promise<ProviderResult<{ provider: MorningInvoiceProvider }>> {
  const base = morningBase(env);
  if (!base.ok) return { ok: false, kind: "refused", code: "environment_refused" };
  if (!credentials) return { ok: false, kind: "auth", code: "no_key" };
  if (credentials.environment !== base.environment) return { ok: false, kind: "auth", code: "environment" };
  let plainKey: string;
  try {
    plainKey = decryptSecret(credentials.envelope, keys, invoiceSecretContext(credentials.organizationId, MORNING_PROVIDER, base.environment, credentials.accountRef));
  } catch (error) {
    // a key the server cannot read: the owner enters it again (the code names the reason, never the value)
    return { ok: false, kind: "auth", code: error instanceof SecretError && error.code === "unknown_version" ? "key_version" : "secret_unreadable" };
  }
  const key = parseKey(plainKey);
  if (!key) return { ok: false, kind: "auth", code: "secret_unreadable" };
  const cacheKey = createHash("sha256").update(`${credentials.organizationId}:${credentials.envelope}`, "utf8").digest("hex");
  return {
    ok: true,
    provider: createMorningInvoiceProvider({
      base: base.base,
      environment: base.environment,
      credentials: key,
      expectedAccountRef: credentials.accountRef,
      cacheKey,
    }),
  };
}
