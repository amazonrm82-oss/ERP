import "server-only";

import { decryptSecret, encryptSecret, type SecretContext } from "@/features/integrations/crypto";
import { currentSecretKey, secretKeyring } from "@/features/integrations/keys-server";

// API-04: a webhook's signing secret is kept as INT-02's envelope (AES-256-GCM under PROVIDER_SECRETS_KEY), bound to its
// business and webhook; the database never sees the plain value. No key = no secret is made (the page says so).

const context = (organizationId: string, webhookId: string): SecretContext => ({
  organizationId,
  integrationId: webhookId,
  externalId: "outgoing-webhook",
});

export function webhookSecretsReady(): boolean {
  return currentSecretKey() !== null;
}

/** Throws SecretError (never the value) when no key is set. */
export function sealWebhookSecret(plain: string, organizationId: string, webhookId: string): string {
  return encryptSecret(plain, currentSecretKey(), context(organizationId, webhookId));
}

/** Throws SecretError (never the value) when it cannot be read. */
export function openWebhookSecret(envelope: string, organizationId: string, webhookId: string): string {
  return decryptSecret(envelope, secretKeyring(), context(organizationId, webhookId));
}
