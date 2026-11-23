import "server-only";

import { decryptSecret, encryptSecret, type SecretContext } from "@/features/integrations/crypto";
import { currentSecretKey, secretKeyring } from "@/features/integrations/keys-server";

/**
 * BIL-03 (INT-02): the provider's token of a saved payment method is encrypted on the server with PROVIDER_SECRETS_KEY before
 * it reaches the database, which keeps the envelope only. The additional data binds it to the setup request that saved it
 * (app.billing_accounts.token_ref; a request id is unique across businesses), so a value copied onto another row does not
 * decrypt. Plain only in memory, for one provider call; never logged or returned.
 */
const context = (tokenRef: string): SecretContext => ({ organizationId: "billing", integrationId: tokenRef, externalId: "card-token" });

export function encryptBillingToken(plain: string, tokenRef: string): string {
  return encryptSecret(plain, currentSecretKey(), context(tokenRef));
}

export function decryptBillingToken(envelope: string, tokenRef: string): string {
  return decryptSecret(envelope, secretKeyring(), context(tokenRef));
}
