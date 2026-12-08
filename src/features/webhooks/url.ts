// API-04: the address an outgoing webhook may send to. Mirrors app.webhook_url_ok() (migration _outgoing_webhooks.sql):
// BIZ-03's link rule (https, a DNS host, never an IP literal) and never a host under a name that only resolves inside a
// network. Both read tests/unit/fixtures/webhook-urls.json. The resolved address is judged again at every send (address.ts).

import { normalizeQrTargetUrl, qrTargetUrlOk } from "@/features/qr-codes/target-url";

const INTERNAL_SUFFIX = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|arpa|test|invalid|example|onion|localdomain)$/;

/** The host of an https address (lower case, no port), or null. */
export function webhookHost(url: string): string | null {
  const authority = /^https:\/\/([^/?#]+)/.exec(url)?.[1];
  return authority ? authority.replace(/:[0-9]+$/, "").toLowerCase() : null;
}

export function webhookUrlOk(url: string): boolean {
  if (!qrTargetUrlOk(url)) return false;
  const host = webhookHost(url);
  return host !== null && !INTERNAL_SUFFIX.test(host);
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
  if (!webhookUrlOk(normalized.url)) return { ok: false, message: "הכתובת צריכה להיות כתובת ציבורית. כתובת של רשת פנימית לא מתקבלת." };
  return { ok: true, url: normalized.url };
}
