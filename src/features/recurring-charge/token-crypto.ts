import "server-only";

import { decryptSecret, encryptSecret, type SecretContext } from "@/features/integrations/crypto";
import { currentSecretKey, secretKeyring } from "@/features/integrations/keys-server";

/**
 * SUB-07 (INT-02): the clearing provider's token of a customer's saved card is encrypted on the server with
 * PROVIDER_SECRETS_KEY before it reaches the database, which keeps the envelope only (app.recurring_charge_tokens). The
 * additional data binds it to the setup request that saved it (its id is unique across businesses), so a value copied onto
 * another row does not decrypt. Plain only in memory, for one provider call; never logged or returned.
 */
const context = (setupId: string): SecretContext => ({ organizationId: "recurring-charge", integrationId: setupId, externalId: "card-token" });

export function encryptRecurringToken(plain: string, setupId: string): string {
  return encryptSecret(plain, currentSecretKey(), context(setupId));
}

export function decryptRecurringToken(envelope: string, setupId: string): string {
  return decryptSecret(envelope, secretKeyring(), context(setupId));
}
