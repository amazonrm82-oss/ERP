import { metaChallenge, metaSignatureValid } from "@/features/meta-leads/signature";
import { rateLimitedJson } from "@/lib/public-rate-limit";

import { whatsappWebhook, type InboundMessage, type InboundStatus } from "./payload";

/**
 * WA-03 (owner (523) א; CLAUDE.md hard rule 5, wave 3 use (2), the approved inbound webhook per provider): WhatsApp Cloud's
 * webhook, with the database handed in (webhook-server.ts binds it), so the order of the checks is tested without one.
 *
 * GET  /api/whatsapp/webhook  answers hub.challenge only when hub.verify_token equals WHATSAPP_VERIFY_TOKEN; reads nothing.
 * POST /api/whatsapp/webhook  refused (401) BEFORE the database is reached, and without logging the body, unless
 *                             X-Hub-Signature-256 is the HMAC of the raw body with WHATSAPP_APP_SECRET; then hands each
 *                             number's messages and statuses to public.whatsapp_inbound (one call per number).
 *
 * Nothing here writes a log line with a body, a number, a name or a message.
 */

export type InboundAnswer = {
  status?: string;
  refused?: string;
  rate_limited?: boolean;
  received?: number;
  retry?: number;
};

export type RateAnswer = { ok?: boolean; rate_limited?: boolean; refused?: string };

export type WhatsAppDb = {
  /** the limits, taken in their own short call before the work (never held across it) */
  rateTake(phoneNumberId: string, items: number): Promise<RateAnswer>;
  inbound(phoneNumberId: string, messages: InboundMessage[], statuses: InboundStatus[]): Promise<InboundAnswer>;
};

export type WhatsAppWebhookDeps = {
  env: Record<string, string | undefined>;
  /** made only after the signature passed */
  db: () => WhatsAppDb | null;
};

/** The largest body read (Meta sends small JSON; a bigger one is refused before it is read in full). */
export const MAX_BODY_BYTES = 256 * 1024;

const noStore = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: noStore });

export function verifyRoute(request: Request, deps: Pick<WhatsAppWebhookDeps, "env">): Response {
  const token = deps.env.WHATSAPP_VERIFY_TOKEN?.trim();
  if (!token) return new Response("not configured", { status: 503, headers: noStore });
  const challenge = metaChallenge(new URL(request.url).searchParams, token);
  if (challenge === null) return new Response("forbidden", { status: 403, headers: noStore });
  return new Response(challenge, { status: 200, headers: { ...noStore, "Content-Type": "text/plain; charset=utf-8" } });
}

async function readBody(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

export async function webhookRoute(request: Request, deps: WhatsAppWebhookDeps): Promise<Response> {
  const appSecret = deps.env.WHATSAPP_APP_SECRET?.trim();
  if (!appSecret) return json(503, { error: "not configured" });
  const body = await readBody(request);
  if (body === null) return json(413, { error: "too large" });
  // the signature first: nothing below runs, and the body is never logged, unless it is Meta's
  if (!metaSignatureValid(body, request.headers.get("x-hub-signature-256"), appSecret)) return json(401, { error: "unauthorized" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: "invalid" });
  }
  const batches = whatsappWebhook(parsed);
  if (batches === null) return json(400, { error: "invalid" });
  if (batches.length === 0) return json(200, { ok: true });

  const db = deps.db();
  if (!db) return json(503, { error: "not configured" });
  let again = false;
  try {
    for (const batch of batches) {
      const rate = await db.rateTake(batch.phoneNumberId, batch.messages.length + batch.statuses.length);
      if (rate.ok !== true) {
        // over a limit (or refused input): nothing of this number is taken now; Meta sends the post again
        again = true;
        continue;
      }
      const answer = await db.inbound(batch.phoneNumberId, batch.messages, batch.statuses);
      if (answer.rate_limited === true || (answer.retry ?? 0) > 0) again = true;
    }
  } catch {
    // Meta sends it again; nothing of the body is logged, and what was stored is not stored twice
    return json(500, { error: "try again" });
  }
  // over a limit, or an entry that can be taken later: Meta tries the post again (stored messages are deduped)
  if (again) return rateLimitedJson({ ok: false });
  return json(200, { ok: true });
}
