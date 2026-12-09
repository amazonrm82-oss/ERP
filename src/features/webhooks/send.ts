// API-04: the rules of one delivery, apart from the network (deliver-server.ts hands in the resolver and the poster), so
// the unit tests can drive every branch: the address rule on every resolved address, the vetted address handed to the
// poster, 2xx = delivered, 3xx = refused redirect, anything else a failure with its status code.

import { isPublicAddress } from "./address";
import { WEBHOOK_PORTS } from "./model";
import { webhookUrlOk } from "./url";

export type SendInput = { url: string; body: string; headers: Record<string, string>; timeoutMs?: number };
export type SendResult = { ok: boolean; status: number | null; code: string | null };
export type PostTarget = {
  address: string;
  host: string;
  hostHeader: string;
  port: number;
  path: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
};
export type PostResult = { status: number | null; error?: "timeout" | "tls_failed" | "connect_failed" };
export type SendDeps = { resolve: (host: string) => Promise<string[]>; post: (target: PostTarget) => Promise<PostResult> };

export const WEBHOOK_TIMEOUT_MS = 10_000;

export async function sendWebhookWith(input: SendInput, deps: SendDeps): Promise<SendResult> {
  if (!webhookUrlOk(input.url)) return { ok: false, status: null, code: "url_invalid" };
  let parsed: URL;
  try {
    parsed = new URL(input.url);
  } catch {
    return { ok: false, status: null, code: "url_invalid" };
  }
  const host = parsed.hostname.toLowerCase();
  // owner (655) ב: 443 or 8443 only, judged again here on the parsed address (the stored one passed the same rule)
  const port = parsed.port === "" ? 443 : Number(parsed.port);
  if (!(WEBHOOK_PORTS as readonly number[]).includes(port)) return { ok: false, status: null, code: "url_invalid" };
  let addresses: string[];
  try {
    addresses = await deps.resolve(host);
  } catch {
    return { ok: false, status: null, code: "dns_failed" };
  }
  if (addresses.length === 0) return { ok: false, status: null, code: "dns_failed" };
  // every address must be public: a host that answers one private address among public ones is refused
  if (!addresses.every(isPublicAddress)) return { ok: false, status: null, code: "address_refused" };
  const result = await deps.post({
    address: addresses[0],
    host,
    hostHeader: parsed.host,
    port,
    path: `${parsed.pathname}${parsed.search}`,
    headers: input.headers,
    body: input.body,
    timeoutMs: input.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
  });
  if (result.error) return { ok: false, status: null, code: result.error };
  const status = result.status;
  if (status === null || status < 100 || status > 599) return { ok: false, status: null, code: "connect_failed" };
  if (status >= 200 && status < 300) return { ok: true, status, code: null };
  if (status >= 300 && status < 400) return { ok: false, status, code: "redirect" };
  return { ok: false, status, code: "http_status" };
}
