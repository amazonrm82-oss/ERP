import { rateLimitedJson } from "@/lib/public-rate-limit";

import { ourLocalParts, plainBody } from "./text";
import type { InboundEmail, InboundEmailProvider } from "./providers/types";

/**
 * CAP-14 / EML-03 / EML-04 (owner (524) ב; CLAUDE.md hard rule 5, wave 3 use (2), the approved inbound webhook per
 * provider): POST /api/email/inbound/<provider>, with the database and the provider handed in (webhook-server.ts binds
 * them), so the order of the checks is tested without either.
 *
 * 404 unless <provider> is the deployment's configured inbound provider (INBOUND_EMAIL_PROVIDER; unset = nothing runs);
 * 413 over 1 MB; 401 BEFORE anything is parsed, logged or the database reached, unless the adapter's signature over the exact
 * raw body is valid. Then, for each of our addresses among the ENVELOPE recipients only (at most 5; the To and Cc headers are
 * the sender's words and never route): public.email_inbound_rate_take (its own short call) and public.email_inbound, with the
 * provider's authentication verdict (DMARC-aligned or not). Nothing here logs an address, a subject or a body.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

export type InboundEmailAnswer = { status?: string };
export type InboundRateAnswer = { ok?: boolean; rate_limited?: boolean; refused?: string };

export type InboundEmailDb = {
  rateTake(localPart: string): Promise<InboundRateAnswer>;
  inbound(provider: string, localPart: string, email: Record<string, unknown>, senderAligned: boolean): Promise<InboundEmailAnswer>;
};

export type InboundEmailDeps = {
  provider: InboundEmailProvider | null;
  domain: string | null;
  /** made only after the signature passed */
  db: () => InboundEmailDb | null;
};

const noStore = { "Cache-Control": "no-store" };
const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: noStore });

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

/** What public.email_inbound is given: the addresses, the subject and the plain text only (HTML never leaves here). */
export function databaseEmail(email: InboundEmail): Record<string, unknown> {
  return {
    id: email.id,
    from: email.from,
    reply_to: email.replyTo,
    to: email.to.slice(0, 50),
    cc: email.cc.slice(0, 50),
    subject: email.subject ? email.subject.slice(0, 1000) : null,
    text: plainBody(email),
    date: email.date,
    attachments: email.attachments,
  };
}

export async function inboundEmailRoute(request: Request, providerParam: string, deps: InboundEmailDeps): Promise<Response> {
  const provider = deps.provider;
  if (!provider || provider.code !== providerParam) return json(404, { error: "not found" });
  if (!deps.domain) return json(503, { error: "not configured" });
  const body = await readBody(request);
  if (body === null) return json(413, { error: "too large" });
  // the signature first: nothing below runs, and the body is never logged, unless it is the provider's
  if (!provider.verify(body, request.headers)) return json(401, { error: "unauthorized" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return json(400, { error: "invalid" });
  }
  const email = provider.parse(parsed);
  if (!email) return json(400, { error: "invalid" });
  // routing reads only where the provider delivered it (the envelope), never the To/Cc headers
  const locals = ourLocalParts(email.recipients, deps.domain);
  if (locals.length === 0) return json(200, { ok: true });

  const db = deps.db();
  if (!db) return json(503, { error: "not configured" });
  const payload = databaseEmail(email);
  let again = false;
  try {
    for (const local of locals) {
      const rate = await db.rateTake(local);
      if (rate.rate_limited === true) {
        again = true;
        continue;
      }
      if (rate.ok !== true) continue;
      const answer = await db.inbound(provider.code, local, payload, email.auth.aligned === true);
      if (answer.status === "retry") again = true;
    }
  } catch {
    // the provider sends it again; nothing of the body is logged, and what was stored is not stored twice
    return json(500, { error: "try again" });
  }
  if (again) return rateLimitedJson({ ok: false });
  return json(200, { ok: true });
}
