import "server-only";

import { secretKeyring } from "@/features/integrations/keys-server";
import type { Json } from "@/lib/database.types";
import { logEvent } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { googleLeadsRoute, type GoogleLeadsDb, type KeyRow } from "./webhook";

/**
 * CAP-13 (owner, 23 December 2026, answer (818) א; CLAUDE.md hard rule 5): the Google Ads lead form webhook. With the
 * service role it calls only public.google_lead_key() (a read: the connection's ids and the key's envelope) and, after
 * the body's google_key matched, public.google_lead_submit(); no table is read or written directly.
 */
function database(): GoogleLeadsDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    async key(hook) {
      const { data, error } = await supabase.rpc("google_lead_key", { p_hook: hook });
      if (error) throw new Error("key failed");
      const row = data as unknown as KeyRow | null;
      return row && typeof row.ciphertext === "string" ? row : null;
    },
    async submit(hook, integrationId, lead) {
      const { data, error } = await supabase.rpc("google_lead_submit", { p_hook: hook, p_integration: integrationId, p_lead: lead as unknown as Json });
      if (error) throw new Error("submit failed");
      return typeof data === "string" ? data : "retry";
    },
  };
}

export const googleLeadsWebhook = (request: Request, hook: string) =>
  googleLeadsRoute(request, hook, {
    db: database,
    keys: secretKeyring(),
    log: (event) => logEvent("warn", event),
  });
