import type { LogFields } from "@/lib/log";
import { redactLogText } from "@/lib/log-redact";
import { requestIdOf } from "@/lib/request-id";

// FXC-13: one server log line per error Next.js captures, keyed by the same digest the error screen shows as
// "קוד שגיאה לתמיכה". Only what helps find the cause: the digest, the route, the kind of request, the method, the path
// without its query (a query can carry a token or personal details), the error's name and redacted message, and (OPS-06)
// the request id. Never other headers, cookies or the body.

// Public secret-link pages and routes carry their token in the path (CLAUDE.md hard rule 5): the segment after one of
// these prefixes is a secret, and the log shows "[token]" instead. Longest prefixes first. Every other path stays
// readable.
const TOKEN_PREFIXES = [
  "/api/forms/booking/manage/",
  "/api/forms/booking/",
  "/api/forms/biz/",
  "/api/forms/lp/",
  "/api/forms/card/",
  "/api/forms/fill/",
  "/api/forms/nps/",
  "/api/forms/csat/",
  "/api/forms/portal/",
  "/api/forms/lib/",
  "/api/forms/order/",
  "/api/forms/prefs/",
  "/api/forms/privacy/",
  "/api/forms/quote/",
  "/api/forms/sign/",
  "/api/forms/statement/",
  "/api/forms/digest-stop/",
  "/api/forms/waitlist-stop/",
  "/api/forms/doc/",
  "/api/forms/unsub/",
  "/api/forms/widget/",
  "/api/calendar-feed/",
  // EML-06: a customer email's open pixel and counted click
  "/api/email/o/",
  "/api/email/c/",
  // SMS-05: the InforU callbacks carry the webhook secret as their last segment
  "/api/sms/inforu/inbound/",
  "/api/sms/inforu/status/",
  "/api/in/",
  "/f/book/manage/",
  "/f/book/",
  "/f/biz/",
  "/f/lp/",
  "/f/card/",
  "/f/fill/",
  "/f/nps/",
  "/f/csat/",
  "/f/digest-stop/",
  "/f/waitlist-stop/",
  "/f/doc/",
  "/f/ads/",
  "/f/agency/",
  "/f/lib/",
  "/f/order/",
  "/f/portal/",
  "/f/project/",
  "/f/prefs/",
  "/f/privacy/",
  "/f/quote/",
  "/f/sign/",
  "/f/statement/",
  "/f/unsub/",
  "/f/q/",
  "/f/w/",
  "/f/widget/",
] as const;
// a form's own link (/f/<token>, /api/forms/<token>): the next segment, unless it is one of the fixed words above
const FORM_PREFIXES: { prefix: string; fixed: readonly string[] }[] = [
  { prefix: "/api/forms/", fixed: ["biz", "booking", "card", "csat", "lp", "digest-stop", "doc", "lib", "nps", "order", "portal", "prefs", "privacy", "quote", "sign", "statement", "unsub", "waitlist-stop", "widget"] },
  { prefix: "/f/", fixed: ["ads", "agency", "biz", "book", "card", "csat", "digest-stop", "doc", "lib", "lp", "nps", "order", "portal", "prefs", "privacy", "project", "quote", "q", "sign", "statement", "unsub", "w", "waitlist-stop", "widget", "embed.js"] },
];

function redactSegment(path: string, prefix: string): string {
  const rest = path.slice(prefix.length);
  const end = rest.indexOf("/");
  const segment = end === -1 ? rest : rest.slice(0, end);
  return segment === "" ? path : `${prefix}[token]${end === -1 ? "" : rest.slice(end)}`;
}

/** The path with the secret token of a public link replaced by "[token]". */
export function redactPublicPath(path: string): string {
  for (const prefix of TOKEN_PREFIXES) {
    if (path.startsWith(prefix)) return redactSegment(path, prefix);
  }
  for (const { prefix, fixed } of FORM_PREFIXES) {
    if (!path.startsWith(prefix)) continue;
    const segment = path.slice(prefix.length).split("/")[0];
    return fixed.includes(segment) ? path : redactSegment(path, prefix);
  }
  return path;
}

export type RequestErrorInfo = { path: string; method: string; headers?: Record<string, string | string[] | undefined> };
export type RequestErrorContext = { routePath?: string; routeType?: string; renderSource?: string };

/**
 * The fields of the structured line (OPS-06, src/lib/log.ts) for a captured error: the digest the user sees as the
 * support code, the route, the kind of request, the method, the path without its query and with a public link's token
 * hidden, the error's name and redacted message, and the request id the proxy set. Nothing else of the request.
 */
export function requestErrorFields(error: unknown, request: RequestErrorInfo, context: RequestErrorContext): LogFields {
  const digest =
    typeof error === "object" && error !== null && "digest" in error && typeof (error as { digest: unknown }).digest === "string"
      ? (error as { digest: string }).digest
      : "none";
  const header = (name: string) => {
    const value = request.headers?.[name];
    return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
  };
  return {
    request_id: requestIdOf({ get: header }),
    digest,
    route: context.routePath ?? "?",
    route_type: `${context.routeType ?? "?"}${context.renderSource ? `/${context.renderSource}` : ""}`,
    method: request.method,
    path: request.path,
    error_name: error instanceof Error ? error.name : typeof error,
    error: error instanceof Error ? redactLogText(error.message) : undefined,
  };
}
