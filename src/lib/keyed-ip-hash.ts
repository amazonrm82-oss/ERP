import "server-only";

import { createHmac } from "node:crypto";
import { logEvent } from "@/lib/log";

// FXS-11 (owner, 13 October 2026): a public page keeps a sender's IP only as a keyed hash, made with the server's
// secret INTAKE_IP_HASH_SECRET, and only for its rate-limit window (the database clears it: crm-form-ip-hashes,
// crm-booking-ip-hashes). Without the secret no hash is kept and a clear error is logged; there is never a fallback
// to a plain hash. Changing the secret only restarts the rate-limit windows.

/** Each public page hashes in its own scope, so one visitor is a different value on each kind of page. */
/** `login` / `login-email` (USR-13): the sign-in lockout hashes the sender and the typed address (never stored plain). */
/** `landing` (LND-14): the landing page's counters (a visit, a sign-up press, a sign-up), only a bucket number kept. */
/** `api` (API-02): the public API's count of answers to keys that are not valid, per sender; only a bucket number kept. */
/** `google-leads` (CAP-13): the Google Ads lead webhook's count of wrong keys per connection and sender (the hook a part). */
/** `public` (OPS-02, owner (40) ב) is the one value per visitor across every public page, for the shared limit before a token is looked up. */
export type IpHashScope = "intake" | "booking" | "card" | "widget" | "waitlist" | "order" | "quote" | "preview" | "statement" | "document" | "public" | "privacy" | "preferences" | "signature" | "library" | "bizpage" | "lpage" | "prefill" | "login" | "login-email" | "digest" | "landing" | "portal" | "project" | "api" | "ads" | "agency" | "email-track" | "google-leads" | "nps" | "csat";

const missingLogged = new Set<string>();

/** The sender's address from the proxy's headers (Vercel sets x-forwarded-for). */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || headers.get("x-real-ip") || null;
}

/**
 * HMAC-SHA256 of `<scope>:<part>:…:<ip>` with the secret, or null (no address, or no secret: logged). `parts` narrow
 * the scope further (a form's token), so the same visitor on two forms gives two values.
 */
export function keyedIpHash(ip: string | null, scope: IpHashScope, ...parts: string[]): string | null {
  if (!ip) return null;
  const secret = process.env.INTAKE_IP_HASH_SECRET;
  if (!secret) {
    // once per scope and process, so a busy page does not flood the log
    if (!missingLogged.has(scope)) {
      missingLogged.add(scope);
      // no IP hash kept, only the per-page rate limits apply (a sync helper, once per process: no request id)
      logEvent("error", "ip_hash.secret_missing", { scope, reason: "INTAKE_IP_HASH_SECRET_not_set" });
    }
    return null;
  }
  return createHmac("sha256", secret).update([scope, ...parts, ip].join(":")).digest("hex");
}
