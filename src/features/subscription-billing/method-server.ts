import "server-only";

import type { Json } from "@/lib/database.types";
import type { createClient } from "@/lib/supabase/server";

import { bindBillingToken } from "./binding-server";
import { openMethodPage } from "./method";
import { billingProviders } from "./providers/select";
import { encryptBillingToken } from "./token-crypto";

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * BIL-03 (owner (461) ב): the payment-method page at the click, with the OWNER'S OWN session (never the service key): the
 * session calls public.billing_method_begin (the active owner, the rate limit) and public.billing_method_record (only that
 * request, by the same person). The provider is called from this server module only.
 */
export async function openBillingMethodPage(supabase: Client, orgId: string, key: string): Promise<{ ok: true; status: string } | { ok: false; error: unknown }> {
  const providers = billingProviders();
  if (!providers) return { ok: false, error: { code: "P0001", hint: "billing:provider", message: "billing" } };
  let failure: unknown = null;
  const status = await openMethodPage({
    provider: providers.billing,
    organizationId: orgId,
    encrypt: encryptBillingToken,
    bind: bindBillingToken,
    calls: {
      begin: async () => {
        const { data, error } = await supabase.rpc("billing_method_begin", { p_org: orgId, p_key: key, p_provider: providers.billing.code });
        if (error) {
          failure = error;
          return { status: "refused", requestId: null };
        }
        const row = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
        return { status: String(row.status ?? ""), requestId: typeof row.request_id === "string" ? row.request_id : null };
      },
      record: async (requestId, result) => {
        const { data, error } = await supabase.rpc("billing_method_record", { p_org: orgId, p_request: requestId, p_result: result as Json });
        if (error) {
          failure = error;
          return "refused";
        }
        const row = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
        return String(row.status ?? "");
      },
    },
  });
  return failure ? { ok: false, error: failure } : { ok: true, status };
}
