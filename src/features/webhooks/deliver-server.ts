import "server-only";

import { lookup } from "node:dns/promises";
import { request } from "node:https";

import { sendWebhookWith, type PostTarget, type PostResult, type SendInput, type SendResult } from "./send";

// API-04 (owner (636) א): the real network side of one delivery. The host is resolved here, every address it resolves to
// must be public (address.ts), and the connection goes to the vetted address itself (no second lookup, so DNS rebinding
// cannot swap it), with the host name as TLS server name and Host header, so the certificate is checked for the host.
// No redirect is followed, at most 5 seconds of DNS lookup and then 10 seconds for the request, at most 64 KB of the answer read, never kept.

const LOOKUP_MS = 5_000;
const ANSWER_MAX = 64 * 1024;

/** Every address the host resolves to (5 s at most). GAP-07's ICS reader uses it too (external-calendars/fetch-server.ts). */
export async function resolve(host: string): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const found = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("lookup timeout")), LOOKUP_MS);
      }),
    ]);
    return found.map((entry) => entry.address);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const TLS_CODE = /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH|ERR_CERT)/;

function post(target: PostTarget): Promise<PostResult> {
  return new Promise((done) => {
    let settled = false;
    const finish = (result: PostResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done(result);
    };
    const req = request(
      {
        host: target.address,
        family: target.address.includes(":") ? 6 : 4,
        servername: target.host,
        port: target.port,
        path: target.path,
        method: "POST",
        agent: false,
        headers: { ...target.headers, Host: target.hostHeader, "Content-Length": String(Buffer.byteLength(target.body)) },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let read = 0;
        res.on("data", (chunk: Buffer) => {
          read += chunk.length;
          if (read > ANSWER_MAX) {
            res.destroy();
            finish({ status });
          }
        });
        res.on("end", () => finish({ status }));
        res.on("error", () => finish({ status }));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish({ status: null, error: "timeout" });
    }, target.timeoutMs);
    req.on("error", (error: NodeJS.ErrnoException) => {
      const code = typeof error.code === "string" ? error.code : "";
      finish({ status: null, error: TLS_CODE.test(code) ? "tls_failed" : "connect_failed" });
    });
    req.end(target.body);
  });
}

export function sendWebhook(input: SendInput): Promise<SendResult> {
  return sendWebhookWith(input, { resolve, post });
}
