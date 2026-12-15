import "server-only";

import { decryptSecret, SecretError, type SecretKey } from "@/features/integrations/crypto";
import { secretKeyring } from "@/features/integrations/keys-server";
import type { ComposedWhatsAppSealed } from "@/features/messaging/providers/types";

/**
 * WA-03 outbound: the business's access token, opened in memory from the ciphertext public.whatsapp_job_compose answered
 * (INT-02: the envelope is bound to the business, the connection and the phone number id). Never logged, kept or returned
 * beyond the one send (WA-05: or the one media download). null = it cannot be read (no key, another key, a damaged envelope).
 */
export function openWhatsAppToken(sealed: Pick<ComposedWhatsAppSealed, "secret" | "integrationId" | "phoneNumberId">, organizationId: string, keys: SecretKey[] = secretKeyring()): string | null {
  if (keys.length === 0) return null;
  try {
    return decryptSecret(sealed.secret, keys, { organizationId, integrationId: sealed.integrationId, externalId: sealed.phoneNumberId });
  } catch (error) {
    if (error instanceof SecretError) return null;
    throw error;
  }
}
