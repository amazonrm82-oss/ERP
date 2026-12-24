import "server-only";

import { request } from "node:https";
import { createGunzip, createInflate } from "node:zlib";

import { resolve } from "@/features/webhooks/deliver-server";

import { fetchIcsWith, type FetchResult, type GetResult, type GetTarget } from "./fetch";

// GAP-07 (owner (825) א): the network side of one ICS read. The host is resolved by API-04's resolver, every address must be
// public (fetch.ts), and the connection goes to the vetted address itself with the host as TLS server name and Host header.
// GET only, no cookie, no redirect followed, at most 10 s and 2 MB of the answer (after gzip/deflate is undone); the body
// is never logged or kept, only the busy times parsed from it.

const TLS_CODE = /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH|ERR_CERT)/;

function get(target: GetTarget): Promise<GetResult> {
  return new Promise((done) => {
    let settled = false;
    // the decompressing stream, destroyed with the request when the read ends early (the cap, a timeout, an error)
    let body: NodeJS.ReadableStream & { destroy?: () => void } | null = null;
    const finish = (result: GetResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (body && typeof body.destroy === "function") body.destroy();
      req.destroy();
      done(result);
    };
    const req = request(
      {
        host: target.address,
        family: target.address.includes(":") ? 6 : 4,
        servername: target.host,
        port: target.port,
        path: target.path,
        method: "GET",
        agent: false,
        headers: { Host: target.hostHeader, Accept: "text/calendar, text/plain;q=0.5", "Accept-Encoding": "gzip, deflate", "User-Agent": "mexuz-calendar" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          finish({ status });
          return;
        }
        const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
        const stream = encoding === "gzip" ? res.pipe(createGunzip()) : encoding === "deflate" ? res.pipe(createInflate()) : res;
        body = stream;
        const chunks: Buffer[] = [];
        let read = 0;
        stream.on("data", (chunk: Buffer) => {
          if (settled) return;
          read += chunk.length;
          if (read > target.maxBytes) {
            finish({ status: null, error: "too_large" });
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => finish({ status, body: Buffer.concat(chunks).toString("utf8") }));
        stream.on("error", () => finish({ status: null, error: "connect_failed" }));
      },
    );
    // the timeout is judged after the loop's pending I/O (setImmediate runs after the poll phase), so a loop blocked by
    // other work never turns an answer that already arrived into a timeout
    const timer = setTimeout(() => setImmediate(() => finish({ status: null, error: "timeout" })), target.timeoutMs);
    req.on("error", (error: NodeJS.ErrnoException) => {
      const code = typeof error.code === "string" ? error.code : "";
      finish({ status: null, error: TLS_CODE.test(code) ? "tls_failed" : "connect_failed" });
    });
    req.end();
  });
}

export function fetchIcs(url: string): Promise<FetchResult> {
  return fetchIcsWith(url, { resolve, get });
}
