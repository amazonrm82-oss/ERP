import "server-only";

import { decryptSecret, encryptSecret, type SecretContext } from "@/features/integrations/crypto";
import { currentSecretKey, secretKeyring } from "@/features/integrations/keys-server";

/**
 * SUB-07 (INT-02): the clearing provider's token of a customer's saved card is encrypted on the server with
 * PROVIDER_SECRETS_KEY before it reaches the database, which keeps the envelope only (app.recurring_charge_tokens). The
 * additional data binds it to its business and to the setup request that saved it (review 6: the business id from the setup
 * row, which the database checks against the event), so a value copied onto another row or business does not decrypt.
 * Plain only in memory, for one provider call; never logged or returned.
 */
const context = (organizationId: string, setupId: string): SecretContext => ({
  organizationId,
  integrationId: setupId,
  externalId: "recurring-charge-card-token",
});

export function encryptRecurringToken(plain: string, organizationId: string, setupId: string): string {
  return encryptSecret(plain, currentSecretKey(), context(organizationId, setupId));
}

export function decryptRecurringToken(envelope: string, organizationId: string, setupId: string): string {
  return decryptSecret(envelope, secretKeyring(), context(organizationId, setupId));
}
