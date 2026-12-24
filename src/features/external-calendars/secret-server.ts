import "server-only";

import { decryptSecret, encryptSecret, SecretError, type SecretContext, type SecretKey } from "@/features/integrations/crypto";
import { currentSecretKey, secretKeyring } from "@/features/integrations/keys-server";

/**
 * GAP-07 (owner (825) א): an external calendar's ICS address is a secret (INT-02). It is encrypted here with the current
 * PROVIDER_SECRETS_KEY, bound to the business, the calendar's id and its person ("ics:<person>"), and only the envelope
 * goes to the database (public.external_calendar_add). The worker opens it in memory for one read. Never logged or shown.
 */
export function icsSecretContext(organizationId: string, calendarId: string, userId: string): SecretContext {
  return { organizationId, integrationId: calendarId, externalId: `ics:${userId}` };
}

/** The envelope of an address, or null when no key is set (the address is then never stored). */
export function sealIcsUrl(url: string, context: SecretContext, key: SecretKey | null = currentSecretKey()): string | null {
  if (!key) return null;
  return encryptSecret(url, key, context);
}

/** The address from the envelope the claim answered; null when it cannot be read (no key, another key, damaged). */
export function openIcsUrl(envelope: string, context: SecretContext, keys: SecretKey[] = secretKeyring()): string | null {
  if (keys.length === 0) return null;
  try {
    return decryptSecret(envelope, keys, context);
  } catch (error) {
    if (error instanceof SecretError) return null;
    throw error;
  }
}

/** Whether this deployment can store and read ICS addresses (a provider secrets key is set). */
export function icsSecretsReady(): boolean {
  return currentSecretKey() !== null;
}
