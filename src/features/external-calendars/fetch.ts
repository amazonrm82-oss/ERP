// GAP-07 (owner (825) א): the rules of one ICS read, apart from the network (fetch-server.ts hands in the resolver and the
// getter), so the unit tests drive every branch. API-04's rules: the address rule again, EVERY resolved address public
// (address.ts), the vetted address handed to the getter (no second lookup), no redirect followed, at most ICS_MAX_BYTES read
// and ICS_TIMEOUT_MS for the request. Only 2xx with a body counts.

import { isPublicAddress } from "@/features/webhooks/address";

import { icsUrlOk } from "./url";

export const ICS_MAX_BYTES = 2 * 1024 * 1024;
export const ICS_TIMEOUT_MS = 10_000;

export type GetTarget = { address: string; host: string; hostHeader: string; port: number; path: string; timeoutMs: number; maxBytes: number };
export type GetResult = { status: number | null; body?: string; error?: "timeout" | "tls_failed" | "connect_failed" | "too_large" };
export type FetchDeps = { resolve: (host: string) => Promise<string[]>; get: (target: GetTarget) => Promise<GetResult> };

/** A failure code the database keeps (= app.external_calendar_codes()). */
export type FetchCode = "url_invalid" | "dns_failed" | "address_refused" | "connect_failed" | "tls_failed" | "timeout" | "redirect" | "http_status" | "too_large";
export type FetchResult = { ok: true; body: string } | { ok: false; code: FetchCode };

export async function fetchIcsWith(url: string, deps: FetchDeps): Promise<FetchResult> {
  if (!icsUrlOk(url)) return { ok: false, code: "url_invalid" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, code: "url_invalid" };
  }
  const port = parsed.port === "" ? 443 : Number(parsed.port);
  if (port !== 443 && port !== 8443) return { ok: false, code: "url_invalid" };
  const host = parsed.hostname.toLowerCase();
  let addresses: string[];
  try {
    addresses = await deps.resolve(host);
  } catch {
    return { ok: false, code: "dns_failed" };
  }
  if (addresses.length === 0) return { ok: false, code: "dns_failed" };
  if (!addresses.every(isPublicAddress)) return { ok: false, code: "address_refused" };
  const result = await deps.get({
    address: addresses[0],
    host,
    hostHeader: parsed.host,
    port,
    path: `${parsed.pathname}${parsed.search}`,
    timeoutMs: ICS_TIMEOUT_MS,
    maxBytes: ICS_MAX_BYTES,
  });
  if (result.error) return { ok: false, code: result.error };
  const status = result.status;
  if (status === null || status < 100 || status > 599) return { ok: false, code: "connect_failed" };
  if (status >= 300 && status < 400) return { ok: false, code: "redirect" };
  if (status < 200 || status >= 300 || typeof result.body !== "string") return { ok: false, code: "http_status" };
  return { ok: true, body: result.body };
}
