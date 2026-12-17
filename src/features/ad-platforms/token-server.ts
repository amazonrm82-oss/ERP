import "server-only";

import { decryptSecret, SecretError, type SecretKey } from "@/features/integrations/crypto";
import { secretKeyring } from "@/features/integrations/keys-server";

/**
 * ADS-02 .. ADS-04: an ad account's access token, opened in memory from the ciphertext public.ad_event_claim /
 * public.ad_spend_claim answered (INT-02: the envelope is bound to the business, the connection and the account id). Never
 * logged, kept or returned beyond the one provider call. null = it cannot be read (no key, another key, a damaged envelope).
 */
export function openAdsToken(sealed: { secret: string; integrationId: string; externalId: string }, organizationId: string, keys: SecretKey[] = secretKeyring()): string | null {
  if (keys.length === 0) return null;
  try {
    return decryptSecret(sealed.secret, keys, { organizationId, integrationId: sealed.integrationId, externalId: sealed.externalId });
  } catch (error) {
    if (error instanceof SecretError) return null;
    throw error;
  }
}
