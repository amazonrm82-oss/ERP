// GAP-07 (owner (825) א): the address of an external calendar (an ICS link) a person may add. API-04's address rule exactly
// (webhookUrlOk: https, a DNS host, never an IP literal or an internal name, port 443 or 8443); a `webcal://` link is read
// as https. The resolved addresses are judged again at every pull (fetch.ts). Pure.

import { normalizeQrTargetUrl } from "@/features/qr-codes/target-url";
import { webhookHost, webhookUrlOk } from "@/features/webhooks/url";

export const ICS_URL_MESSAGES = {
  empty: "יש להדביק את קישור ה-ICS של היומן.",
  notHttps: "הקישור צריך להתחיל ב-https:// או ב-webcal://.",
  credentials: "הקישור לא יכול לכלול שם משתמש או סיסמה.",
  tooLong: "הקישור ארוך מדי (עד 2,000 תווים).",
  invalid: "הקישור אינו תקין. כתובת IP או כתובת של רשת פנימית לא מתקבלות.",
  port: "אפשר לקרוא רק מפורט 443 (ברירת המחדל) או 8443.",
} as const;

/** What a person pasted, as the address to keep (encrypted) and its host for the screen, or a Hebrew message. */
export function normalizeIcsUrl(input: string): { ok: true; url: string; host: string } | { ok: false; message: string } {
  const trimmed = input.trim();
  if (trimmed === "") return { ok: false, message: ICS_URL_MESSAGES.empty };
  const https = /^webcals?:\/\//i.test(trimmed) ? trimmed.replace(/^webcals?:\/\//i, "https://") : trimmed;
  const normalized = normalizeQrTargetUrl(https);
  if (!normalized.ok) {
    if (normalized.problem === "empty") return { ok: false, message: ICS_URL_MESSAGES.empty };
    if (normalized.problem === "not-https") return { ok: false, message: ICS_URL_MESSAGES.notHttps };
    if (normalized.problem === "credentials") return { ok: false, message: ICS_URL_MESSAGES.credentials };
    if (normalized.problem === "too-long") return { ok: false, message: ICS_URL_MESSAGES.tooLong };
    return { ok: false, message: ICS_URL_MESSAGES.invalid };
  }
  if (!webhookUrlOk(normalized.url)) {
    const port = /^https:\/\/[^/?#]*:([0-9]+)/.exec(normalized.url)?.[1];
    return { ok: false, message: port && port !== "443" && port !== "8443" ? ICS_URL_MESSAGES.port : ICS_URL_MESSAGES.invalid };
  }
  const host = webhookHost(normalized.url);
  if (!host || !/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(host)) return { ok: false, message: ICS_URL_MESSAGES.invalid };
  return { ok: true, url: normalized.url, host };
}

/** Whether a stored address may be read (the same rule, judged again by the worker after decrypting it). */
export function icsUrlOk(url: string): boolean {
  return webhookUrlOk(url);
}
