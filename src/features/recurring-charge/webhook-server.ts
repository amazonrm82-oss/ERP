import "server-only";

import { paymentProvider } from "@/features/payment-links/providers/select";
import { bindRecurringToken } from "@/features/subscription-billing/binding-server";
import type { Json } from "@/lib/database.types";
import { logEvent } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { encryptRecurringToken } from "./token-crypto";
import { recurringWebhookRoute, type RecurringWebhookDb } from "./webhook";

/**
 * SUB-06/07 (owner (780) א), hard rule 5: the service_role path of the clearing provider's recurring-charge webhook. The
 * route in webhook.ts calls `database` only after the provider's signature check passed, so no service-key client exists
 * before it; it calls only public.recurring_charge_webhook(); no table is read or written with the service key. Log lines
 * carry codes only, never the body.
 */
function database(): RecurringWebhookDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    record: async (provider, event) => {
      const { data, error } = await supabase.rpc("recurring_charge_webhook", { p_provider: provider, p_event: event as Json });
      if (error) throw new Error("recurring charge webhook failed");
      return data;
    },
  };
}

const log = (event: string, fields: { status?: string; reason?: string }) => logEvent("info", event, fields);

export function recurringChargeWebhook(request: Request, provider: string) {
  return recurringWebhookRoute(request, provider, {
    provider: () => paymentProvider(),
    db: database,
    encrypt: encryptRecurringToken,
    bind: bindRecurringToken,
    log,
  });
}
