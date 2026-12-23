import "server-only";

import { secretKeyring } from "@/features/integrations/keys-server";
import { publicSenderAddress } from "@/lib/ip-prefix";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import type { Json } from "@/lib/database.types";
import { logEvent } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { googleLeadsEnabled } from "./enabled";
import { googleLeadsRoute, type GoogleLeadsDb, type KeyRow } from "./webhook";

/**
 * CAP-13 (owner, 23 December 2026, answer (818) א; CLAUDE.md hard rule 5): the Google Ads lead form webhook. With the
 * service role it calls only public.google_lead_key() (a read: the connection's ids and the key's envelope),
 * public.google_lead_sender() (this connection's wrong keys from the sender, a bucket number only) and, after the body's
 * google_key matched,
 * public.google_lead_submit(); no table is read or written directly. Nothing at all until GOOGLE_ADS_LEADS_ENABLED=on.
 */
function database(): GoogleLeadsDb | null {
  const supabase = createServiceClient();
  if (!supabase) return null;
  return {
    async sender(integrationId, ipHash, miss) {
      const { data, error } = await supabase.rpc("google_lead_sender", { p_integration: integrationId, p_ip_hash: ipHash, p_miss: miss });
      if (error) throw new Error("sender failed");
      return data !== false;
    },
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
    enabled: googleLeadsEnabled(),
    sender: keyedIpHash(publicSenderAddress(clientIp(request.headers)), "google-leads", hook),
    db: database,
    keys: secretKeyring(),
    log: (event) => logEvent("warn", event),
  });
