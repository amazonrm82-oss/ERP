// API-04: the address an outgoing webhook may send to. Mirrors app.webhook_url_ok() (migration _outgoing_webhooks.sql):
// BIZ-03's link rule (https, a DNS host, never an IP literal), never a host under a name that only resolves inside a
// network, and (owner (655) ב) port 443, written or not, or 8443 only. Both read tests/unit/fixtures/webhook-urls.json.
// The resolved address is judged again at every send (address.ts), and the sender refuses any other port (send.ts).

import { normalizeQrTargetUrl, qrTargetUrlOk } from "@/features/qr-codes/target-url";

const INTERNAL_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion|localdomain)$/;

/** The host of an https address (lower case, no port), or null. */
export function webhookHost(url: string): string | null {
  const authority = /^https:\/\/([^/?#]+)/.exec(url)?.[1];
  return authority ? authority.replace(/:[0-9]+$/, "").toLowerCase() : null;
}

/** The port as written after the host ("443" when none is), exactly as the database reads it. */
export function webhookPortText(url: string): string | null {
  const authority = /^https:\/\/([^/?#]+)/.exec(url)?.[1];
  if (!authority) return null;
  return /:([0-9]*)$/.exec(authority)?.[1] ?? "443";
}

export function webhookUrlOk(url: string): boolean {
  if (!qrTargetUrlOk(url)) return false;
  const host = webhookHost(url);
  const port = webhookPortText(url);
  return host !== null && !INTERNAL_SUFFIX.test(host) && (port === "443" || port === "8443");
}

/** What a person typed, as the address to store (the browser's normalized form), or a Hebrew message. */
export function normalizeWebhookUrl(input: string): { ok: true; url: string } | { ok: false; message: string } {
  const normalized = normalizeQrTargetUrl(input);
  if (!normalized.ok) {
    if (normalized.problem === "empty") return { ok: false, message: "יש להזין את הכתובת שאליה יישלחו האירועים." };
    if (normalized.problem === "not-https") return { ok: false, message: "הכתובת צריכה להתחיל ב-https://." };
    if (normalized.problem === "credentials") return { ok: false, message: "הכתובת לא יכולה לכלול שם משתמש או סיסמה." };
    if (normalized.problem === "too-long") return { ok: false, message: "הכתובת ארוכה מדי (עד 2,000 תווים)." };
    return { ok: false, message: "הכתובת אינה תקינה. כתובת IP או כתובת של רשת פנימית לא מתקבלות." };
  }
  const port = webhookPortText(normalized.url);
  if (port !== "443" && port !== "8443") return { ok: false, message: "אפשר לשלוח רק לפורט 443 (ברירת המחדל) או 8443." };
  if (!webhookUrlOk(normalized.url)) return { ok: false, message: "הכתובת צריכה להיות כתובת ציבורית. כתובת של רשת פנימית לא מתקבלת." };
  return { ok: true, url: normalized.url };
}
