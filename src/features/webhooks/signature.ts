// API-04 (owner (636) א): every event is signed with the destination's own secret.
// X-Mexuz-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>. The receiver recomputes it over the raw body
// and refuses an old t (the page tells them: 5 minutes). Pure apart from the random bytes of a new secret.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "X-Mexuz-Signature";
export const EVENT_HEADER = "X-Mexuz-Event";
export const DELIVERY_HEADER = "X-Mexuz-Delivery";

/** A new signing secret: "whsec_" and 32 random bytes as base64url; the hint is its first 10 characters. */
export function newWebhookSecret(): { plain: string; hint: string } {
  const plain = `whsec_${randomBytes(32).toString("base64url")}`;
  return { plain, hint: plain.slice(0, 10) };
}

export function signatureValue(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${signatureValue(secret, timestamp, body)}`;
}

/** The receiver's check (documented on the settings page; used by the tests): the header matches and t is recent. */
export function verifySignature(secret: string, header: string, body: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  const match = /^t=([0-9]{1,12}),v1=([0-9a-f]{64})$/.exec(header);
  if (!match) return false;
  const t = Number(match[1]);
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false;
  const expected = Buffer.from(signatureValue(secret, t, body), "hex");
  const given = Buffer.from(match[2], "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
