import { readLimitedBody } from "@/features/ad-leads/read-body";
import { decryptSecret, SecretError, type SecretKey } from "@/features/integrations/crypto";
import { rateLimitedJson } from "@/lib/public-rate-limit";

import { googleKeyMatches, HOOK } from "./key";
import { googleWebhook, type GoogleLead } from "./payload";

/**
 * CAP-13 (owner (818) א): the Google Ads lead form webhook, with the database and the keys handed in (webhook-server.ts
 * binds them), so the order of the checks is tested without a database.
 *
 * POST /api/google-ads/leads/<hook>
 *   0. until the owner switches Google Ads leads on (GOOGLE_ADS_LEADS_ENABLED=on), 503 and nothing else is read;
 *   1. the hook is 32 hex, else 404; a body over 64 KB is refused (413) before it is read in full;
 *   2. the body is parsed (Google puts the key in it) but nothing of it is logged;
 *   3. the connection's key envelope is READ (public.google_lead_key: nothing is written), decrypted in memory and compared
 *      with the body's google_key timing-safe; no live connection = 404 (never counted); a sender (keyed IP hash with the
 *      hook) that sent a wrong key 30 times in 10 minutes to THIS connection gets 429 before the decrypt; a wrong key = 401,
 *      one count for this connection and sender (public.google_lead_sender), and one redacted counter line;
 *   4. only then public.google_lead_submit writes: the arrival (the lead id taken once) and the lead through intake_submit.
 * A failure that may pass answers 503 so Google sends the lead again (the arrival waits, holding no personal data); a
 * connection over its limit answers 429.
 */

export type KeyRow = { organization_id: string; integration_id: string; ciphertext: string };
export type GoogleLeadsDb = {
  /** this connection's wrong keys from the sender: miss false = may it go on; miss true = count one wrong key */
  sender(integrationId: string, ipHash: string | null, miss: boolean): Promise<boolean>;
  key(hook: string): Promise<KeyRow | null>;
  submit(hook: string, integrationId: string, lead: GoogleLead): Promise<string>;
};
export type GoogleLeadsDeps = {
  /** GOOGLE_ADS_LEADS_ENABLED=on (enabled.ts) */
  enabled: boolean;
  /** the sender's keyed IP hash (scope google-leads, with the hook), or null (no address or no secret: not limited) */
  sender: string | null;
  db: () => GoogleLeadsDb | null;
  keys: SecretKey[];
  /** one redacted line, no body, no key, no hook */
  log: (event: "google_leads.key_refused" | "google_leads.secret_unreadable" | "google_leads.submit_failed") => void;
};

export const MAX_BODY_BYTES = 64 * 1024;

const noStore = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: noStore });

export async function googleLeadsRoute(request: Request, hook: string, deps: GoogleLeadsDeps): Promise<Response> {
  if (!deps.enabled) return json(503, { error: "not available" });
  if (!HOOK.test(hook)) return json(404, { error: "not found" });
  const body = await readLimitedBody(request, MAX_BODY_BYTES);
  if (body === null) return json(413, { error: "too large" });
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: "invalid" });
  }
  const webhook = googleWebhook(parsed);
  if (webhook === null || webhook.googleKey === null) return json(401, { error: "unauthorized" });
  if (deps.keys.length === 0) return json(503, { error: "not configured" });
  const db = deps.db();
  if (!db) return json(503, { error: "not configured" });

  let row: KeyRow | null;
  try {
    row = await db.key(hook);
  } catch {
    return json(503, { error: "try again" });
  }
  // an unknown hook is never counted: Google's shared servers must not lose another business's leads to it
  if (!row) return json(404, { error: "not found" });
  const known = row;
  try {
    if (!(await db.sender(known.integration_id, deps.sender, false))) return rateLimitedJson({ ok: false });
  } catch {
    return json(503, { error: "try again" });
  }
  // a wrong key is counted, but a database error while counting never turns into an answer of its own
  const miss = async () => {
    try {
      await db.sender(known.integration_id, deps.sender, true);
    } catch {
      // counted on the next wrong key
    }
  };
  let expected: string;
  try {
    expected = decryptSecret(row.ciphertext, deps.keys, { organizationId: row.organization_id, integrationId: row.integration_id, externalId: hook });
  } catch (error) {
    if (!(error instanceof SecretError)) throw error;
    deps.log("google_leads.secret_unreadable");
    return json(503, { error: "not configured" });
  }
  // the key first: nothing below writes unless it is the business's own
  if (!googleKeyMatches(webhook.googleKey, expected)) {
    await miss();
    deps.log("google_leads.key_refused");
    return json(401, { error: "unauthorized" });
  }
  if (!webhook.lead.is_test && webhook.lead.lead_id === null) return json(400, { error: "invalid" });

  let outcome: string;
  try {
    outcome = await db.submit(hook, row.integration_id, webhook.lead);
  } catch {
    deps.log("google_leads.submit_failed");
    return json(503, { error: "try again" });
  }
  if (outcome === "rate_limited") return rateLimitedJson({ ok: false });
  if (outcome === "retry") return json(503, { error: "try again" });
  if (outcome === "unknown") return json(404, { error: "not found" });
  // accepted, duplicate, refused (taken once: Google must not send it again) and test
  return json(200, { ok: true });
}
