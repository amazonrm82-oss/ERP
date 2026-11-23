import "server-only";

import type { Json } from "@/lib/database.types";
import { logEvent } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { billingProviders } from "./providers/select";
import { encryptBillingToken } from "./token-crypto";
import { billingWebhookRoute, type BillingWebhookDb } from "./webhook";

/**
 * BIL-03 (owner (419) א), wave 3 use (2) of hard rule 5: the service_role path of the billing provider's webhook. The route in
 * webhook.ts calls `database` only after the provider's signature check passed; it calls only public.billing_webhook(); no
 * table is read or written with the service key. Log lines carry codes only, never the body.
 */
function database(): BillingWebhookDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    record: async (provider, event) => {
      const { data, error } = await supabase.rpc("billing_webhook", { p_provider: provider, p_event: event as Json });
      if (error) throw new Error("billing webhook failed");
      return data;
    },
  };
}

const log = (event: string, fields: { status?: string; reason?: string }) => logEvent("info", event, fields);

export function billingWebhook(request: Request, provider: string) {
  return billingWebhookRoute(request, provider, { provider: () => billingProviders()?.billing ?? null, db: database, encrypt: encryptBillingToken, log });
}
