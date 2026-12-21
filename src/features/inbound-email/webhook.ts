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
 * Owner (784) א: when an email is stored, each attachment the database accepted is uploaded to the path it minted (record-files,
 * upsert off, the declared type) and recorded through public.email_attachment_record, which keeps it as a record file only
 * when the object is exactly what was declared. The 1 MB body cap stays: Vercel takes at most about 4.5 MB a request, and a
 * real adapter fetches large attachments from its provider's API by id through `read()`, outside the body.
 */
export const MAX_BODY_BYTES = 1024 * 1024;

export type InboundEmailAnswer = { status?: string; uploads?: unknown };

/** owner (784) א: what public.email_attachment_record is told about one attachment */
export type AttachmentOutcome = { outcome: "uploaded" } | { outcome: "not_stored"; code: "provider" | "size" | "unavailable" };
export type InboundRateAnswer = { ok?: boolean; rate_limited?: boolean; refused?: string };

export type InboundEmailDb = {
  rateTake(localPart: string): Promise<InboundRateAnswer>;
  inbound(provider: string, localPart: string, email: Record<string, unknown>, senderAligned: boolean): Promise<InboundEmailAnswer>;
  /** owner (784) א: puts the bytes at the path the database minted (record-files, upsert off); false when it failed */
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<boolean>;
  /** owner (784) א: public.email_attachment_record */
  recordAttachment(id: string, outcome: AttachmentOutcome): Promise<void>;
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
    // owner (784) א: each file's name, declared type and size only (never the bytes); the database judges them
    attachment_files: email.attachmentFiles.slice(0, MAX_LISTED_ATTACHMENTS).map((a) => ({
      filename: a.filename === null ? null : a.filename.slice(0, 1000),
      content_type: a.contentType === null ? null : a.contentType.slice(0, 200),
      size: a.size,
    })),
  };
}

/** the database judges at most this many listed attachments (it keeps at most 10 an email) */
export const MAX_LISTED_ATTACHMENTS = 50;

/** A declared type as the database folds it (app.whatsapp_media_mime): lower case, without parameters; null when not a type. */
export function foldMime(value: string | null): string | null {
  const v = (value ?? "").split(";")[0].replace(/^ +| +$/g, "").toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,60}$/.test(v) ? v : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The database's answer: the attachments to upload ({index, id, path}); anything malformed is left out. */
export function uploadsOf(answer: InboundEmailAnswer): Array<{ index: number; id: string; path: string }> {
  if (!Array.isArray(answer.uploads)) return [];
  const out: Array<{ index: number; id: string; path: string }> = [];
  for (const u of answer.uploads.slice(0, 10)) {
    if (typeof u !== "object" || u === null) continue;
    const { index, id, path } = u as Record<string, unknown>;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || typeof id !== "string" || !UUID.test(id)) continue;
    if (typeof path !== "string" || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(path)) continue;
    out.push({ index, id, path });
  }
  return out;
}

/**
 * owner (784) א: uploads each accepted attachment to the path the database minted for it, then records it. The email is
 * already stored: a failure here never fails the webhook (a row left pending is ended by the sweep, its path cleaned up).
 */
async function storeAttachments(db: InboundEmailDb, email: InboundEmail, answer: InboundEmailAnswer): Promise<void> {
  for (const upload of uploadsOf(answer)) {
    try {
      const file = email.attachmentFiles[upload.index];
      const mime = file ? foldMime(file.contentType) : null;
      let bytes: Uint8Array | null = null;
      if (file && mime) {
        try {
          bytes = await file.read();
        } catch {
          bytes = null;
        }
      }
      if (!file || !mime || bytes === null) {
        await db.recordAttachment(upload.id, { outcome: "not_stored", code: file ? "provider" : "unavailable" });
      } else if (bytes.byteLength !== file.size) {
        await db.recordAttachment(upload.id, { outcome: "not_stored", code: "size" });
      } else if (await db.upload(upload.path, bytes, mime)) {
        await db.recordAttachment(upload.id, { outcome: "uploaded" });
      } else {
        await db.recordAttachment(upload.id, { outcome: "not_stored", code: "provider" });
      }
    } catch {
      // nothing of the file is logged; the row stays pending until the sweep ends it
    }
  }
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
      if (answer.status === "stored") await storeAttachments(db, email, answer);
    }
  } catch {
    // the provider sends it again; nothing of the body is logged, and what was stored is not stored twice
    return json(500, { error: "try again" });
  }
  if (again) return rateLimitedJson({ ok: false });
  return json(200, { ok: true });
}
