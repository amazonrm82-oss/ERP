import { readLimitedBody } from "@/features/ad-leads/read-body";
import { decryptSecret, SecretError, type SecretKey } from "@/features/integrations/crypto";
import { withTimeout } from "@/features/meta-leads/timeout";
import { rateLimitedJson } from "@/lib/public-rate-limit";

import { finishLeadFrom, type FinishLead } from "./fields";
import type { TiktokLeadsProvider } from "./provider/types";
import { TIKTOK_SIGNATURE_HEADER, tiktokSignatureValid } from "./signature";
import { tiktokLeadWebhook } from "./webhook-payload";

/**
 * CAP-13 (owner (818) א): the TikTok Lead Generation webhook and its sweep, with the database, the provider, the keys and
 * the secrets handed in (webhook.ts / sweep.ts read the env; webhook-server.ts binds the database), so the order of the
 * checks is tested without a database. CAP-11's shape:
 *
 * POST /api/tiktok/leads        refused (401) BEFORE the database is reached, and without logging the body, unless the
 *                               signature is the HMAC of the raw body with the App Secret; then records the lead ids
 *                               (tiktok_lead_receive), answers TikTok, and only then fetches up to 5 new ones.
 * POST /api/tiktok/leads/sweep  woken by the database with the shared secret; fetches what is due again.
 *
 * The access token is decrypted only for the one API call, never logged, never returned.
 */

export type ReceiveAnswer = { status: "ok" | "rate_limited" | "unknown_advertiser"; new?: number; arrivals?: string[] };
export type Claimed = {
  arrival: string;
  lease: string;
  tiktok_lead_id: string;
  organization_id: string;
  integration_id: string;
  advertiser_id: string;
  ciphertext: string;
};

export type TiktokLeadsDb = {
  receive(advertiserId: string, leads: { id: string }[]): Promise<ReceiveAnswer>;
  claim(limit: number, ids: string[] | null): Promise<Claimed[]>;
  finish(arrival: string, lease: string, lead: FinishLead | null, error: string | null): Promise<string>;
};

export type TiktokLeadsDeps = {
  /** made only after every check that needs no database passed */
  db: () => TiktokLeadsDb | null;
  provider: TiktokLeadsProvider | null;
  keys: SecretKey[];
  /** work to run after TikTok has its answer (next/server `after`); tests run it at once */
  defer: (work: () => Promise<void>) => void;
};

export const MAX_BODY_BYTES = 256 * 1024;
const DEFERRED_FETCHES = 5;
const SWEEP_BATCH = 5;
const SWEEP_ROUNDS = 5;

const noStore = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: noStore });

/** Fetches claimed leads and hands each outcome to the database. Answers how many ended. */
export async function fetchClaimed(claimed: Claimed[], db: TiktokLeadsDb, provider: TiktokLeadsProvider, keys: SecretKey[]): Promise<number> {
  let ended = 0;
  for (const item of claimed) {
    let token: string;
    try {
      token = decryptSecret(item.ciphertext, keys, { organizationId: item.organization_id, integrationId: item.integration_id, externalId: item.advertiser_id });
    } catch (error) {
      if (!(error instanceof SecretError)) throw error;
      await db.finish(item.arrival, item.lease, null, "secret_unreadable");
      continue;
    }
    const result = await withTimeout(provider.fetchLead(item.tiktok_lead_id, token, item.advertiser_id), { ok: false as const, code: "provider_unavailable" as const });
    const outcome = result.ok
      ? await db.finish(item.arrival, item.lease, finishLeadFrom(result.lead), null)
      : await db.finish(item.arrival, item.lease, null, result.code);
    if (outcome === "accepted" || outcome === "duplicate" || outcome === "refused") ended += 1;
  }
  return ended;
}

export async function tiktokWebhookRoute(request: Request, appSecret: string | undefined, deps: TiktokLeadsDeps): Promise<Response> {
  const secret = appSecret?.trim();
  if (!secret) return json(503, { error: "not configured" });
  const body = await readLimitedBody(request, MAX_BODY_BYTES);
  if (body === null) return json(413, { error: "too large" });
  // the signature first: nothing below runs, and the body is never logged, unless it is TikTok's
  if (!tiktokSignatureValid(body, request.headers.get(TIKTOK_SIGNATURE_HEADER), secret)) return json(401, { error: "unauthorized" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: "invalid" });
  }
  const groups = tiktokLeadWebhook(parsed);
  if (groups === null) return json(400, { error: "invalid" });
  if (groups.length === 0) return json(200, { ok: true });

  const db = deps.db();
  if (!db) return json(503, { error: "not configured" });
  const arrivals: string[] = [];
  let limited = false;
  try {
    for (const group of groups) {
      const answer = await db.receive(group.advertiserId, group.leads);
      if (answer.status === "rate_limited") limited = true;
      arrivals.push(...(answer.arrivals ?? []));
    }
  } catch {
    return json(500, { error: "try again" });
  }

  const provider = deps.provider;
  if (provider && deps.keys.length > 0 && arrivals.length > 0) {
    deps.defer(async () => {
      try {
        const claimed = await db.claim(DEFERRED_FETCHES, arrivals.slice(0, DEFERRED_FETCHES));
        await fetchClaimed(claimed, db, provider, deps.keys);
      } catch {
        // recorded already; the sweep fetches it
      }
    });
  }
  if (limited) return rateLimitedJson({ ok: false });
  return json(200, { ok: true });
}

/** The sweep, after the route checked the shared secret. */
export async function tiktokSweepCore(deps: TiktokLeadsDeps): Promise<Response> {
  if (!deps.provider || deps.keys.length === 0) return json(503, { error: "not configured" });
  const db = deps.db();
  if (!db) return json(503, { error: "not configured" });
  let claimedTotal = 0;
  let ended = 0;
  try {
    for (let round = 0; round < SWEEP_ROUNDS; round += 1) {
      const claimed = await db.claim(SWEEP_BATCH, null);
      if (claimed.length === 0) break;
      claimedTotal += claimed.length;
      ended += await fetchClaimed(claimed, db, deps.provider, deps.keys);
    }
  } catch {
    return json(500, { error: "sweep failed" });
  }
  return json(200, { claimed: claimedTotal, ended });
}
