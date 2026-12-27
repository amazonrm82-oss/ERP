import { getSupabaseEnv } from "@/lib/env";
import { logEvent, type LogFields } from "@/lib/log";

import { brandPalette, normalizeHex } from "@/features/branding/color";
import { isLogoPath } from "@/features/branding/logo";
import { emailBlocksText, parseEmailBlocks, type EmailBlock } from "@/features/message-templates/email-blocks";
import type { EmailTracking, LoadedEmail, MessagingProvider, ProviderResult } from "./types";

type Env = Record<string, string | undefined>;

/**
 * EML-01 (owner's answer (268) א): Resend, the email provider of one Mexuz platform account. The account's settings, set by
 * the owner in Vercel; THIS FILE IS THE ONLY READER of them (eslint, unit test):
 *   RESEND_API_KEY   the account's API key (Resend's dashboard: API Keys, "Sending access")
 *   RESEND_FROM      the platform address every email goes out from (an address of a domain verified in Resend, e.g.
 *                    noreply@mexuzsystem.com); the business's display name is put in front of it
 * Without both (a key and a plain address) there is no adapter (null), so the email channel has no provider and its jobs wait
 * in the queue unclaimed; nothing changes on a deployment without them.
 *
 * Sending (Resend's API reference, "Send Email"):
 *   POST https://api.resend.com/emails, Authorization: Bearer <key>, Content-Type: application/json,
 *   Idempotency-Key: the job id (Resend answers a repeated key with the first answer, never a second email),
 *   {from: "<business> <RESEND_FROM>", to: [address], subject, text, html, reply_to?, headers?: List-Unsubscribe,
 *    attachments?: [{filename, content (base64), content_type}]}
 *   answer 200 {id}; 429 = throttled; 4xx = refused (nothing sent); 5xx = unknown.
 *   Retried only for a 429 and a failure before any connection; a 401/403 (our key refused: nothing was sent) ends the job
 *   at once, final, code 'key_refused' (owner's answer (7) ב, 13 November 2026), with one error line `email.key_refused`
 *   (ids only) and the warning on the platform panel's dashboard (public.platform_email_health); a timeout,
 *   a 5xx, a 409 (the idempotency key already used) or an unreadable answer ends the job "unknown" (it may have been sent:
 *   never a second send).
 * Everything sent is ONLY what public.email_job_compose answered (the database fills and judges it) and the files read at
 * the paths it named; the address, the text and the key are never logged, kept or returned. One call per message, within
 * 10 seconds plus 2 per started megabyte of the request, at most 40 (resendTimeoutMs).
 */
export const RESEND_SEND_URL = "https://api.resend.com/emails";
export const RESEND_TIMEOUT_MS = 10_000;

// errors that mean no connection was made, so nothing was sent (Node's fetch: error.cause.code)
const PRE_CONNECT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
// MSG-03: the provider's id is kept only in this shape
const PROVIDER_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
// a plain address (the same shape as app.email_address_ok)
const ADDRESS = /^[^@\s,;<>"'\\()]+@[^@\s,;<>"'\\()]+\.[^@\s,;<>"'\\().]+$/;

function causeCode(error: unknown): string | null {
  const cause = error && typeof error === "object" ? (error as { cause?: unknown }).cause : undefined;
  const code = cause && typeof cause === "object" ? (cause as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : null;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Whether a text is a plain email address (no display name, nothing that changes a header). */
export function plainEmailAddress(value: string | null | undefined): boolean {
  return typeof value === "string" && value.length <= 254 && ADDRESS.test(value) && !/[\u0000-\u001f\u007f]/.test(value);
}

/** The platform address the emails go out from, or null when it is not a plain address. */
function fromAddress(env: Env): string | null {
  const address = env.RESEND_FROM?.trim() ?? "";
  return plainEmailAddress(address) ? address : null;
}

/** Whether the platform's Resend account is set (a key and a plain sender address). Answers a boolean only. */
export function resendAccountReady(env: Env = process.env): boolean {
  return (env.RESEND_API_KEY?.trim() ?? "") !== "" && fromAddress(env) !== null;
}

// review of EML-01 (findings 3, 8): characters that never go into a header or a file name: C0 and C1 controls, the line and
// paragraph separators, and every format character (Cf: bidi marks and overrides, zero-width characters)
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

/**
 * The display name in front of the platform address: no control, separator or format character, quote, angle bracket,
 * backslash or "@", 70 characters at most.
 */
export function senderDisplayName(name: string | null | undefined): string {
  const clean = (name ?? "").replace(UNSAFE, " ").replace(/["<>\\@]/g, " ").replace(/\s+/g, " ").trim();
  return [...clean].slice(0, 70).join("").trim();
}

/**
 * An attachment's file name as it goes out: no control, separator or format character and no path separator, at most 100
 * characters before the extension; the extension (letters and digits, up to 10) is kept. Never empty.
 */
export function attachmentFilename(name: string | null | undefined): string {
  const clean = (name ?? "").replace(UNSAFE, "").replace(/[\/\\]/g, "_").replace(/\s+/g, " ").trim();
  const dot = clean.lastIndexOf(".");
  const ext = dot >= 0 && /^[A-Za-z0-9]{1,10}$/.test(clean.slice(dot + 1)) ? clean.slice(dot + 1) : "";
  const base = [...(ext ? clean.slice(0, dot) : clean)].slice(0, 100).join("").replace(/^[.\s]+|[.\s]+$/g, "");
  return `${base || "file"}${ext ? `.${ext}` : ""}`;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// a link stands alone: nothing that could continue a URL right before it (a ':' or a Hebrew letter may: the href is always
// the exact listed URL) and nothing after it but space or punctuation
const LINK_BEFORE_CONTINUES = /[A-Za-z0-9._~/?#@!$&*+=%-]/;
const LINK_AFTER = /[\s.,;:!?)\]>"'\u00a0]/;

/**
 * The HTML part of an email from its text: every character escaped, a line break per line, right to left. Only the exact
 * https URLs the composer put in the text itself (`links`: the minted links and the stored review link) are made clickable,
 * where they stand alone; any other address in the text (a name or a field a customer typed) stays plain text. Never http.
 */
/**
 * FLD-04 / DSN-17: the business's look on an email it sends to its OWN customers (never on Mexuz's service emails to staff or
 * to people signing up). `logoUrl` is the public address of the logo in the org-logos bucket (shown only when it is exactly
 * such an https address), `color` the colour as the business picked it (shown as brandPalette's light accent, which meets
 * 4.5:1 against white, on the header's line and the links only). The name is the logo's alt text, or the header's text
 * when there is no logo.
 */
export type EmailBrand = { name: string; logoUrl: string | null; color: string | null };

const LOGO_URL = /^https:\/\/[^\s<>"'?#]+\/storage\/v1\/object\/public\/org-logos\/([^\s<>"'?#]+)$/;

/** The logo address when it is a public org-logos object over https, else null. */
export function emailLogoUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  const match = LOGO_URL.exec(url);
  if (!match || !isLogoPath(match[1])) return null;
  // review: only our own Supabase origin, never another host with the same path
  const base = getSupabaseEnv()?.url;
  if (base) {
    try {
      if (new URL(url).origin !== new URL(base).origin) return null;
    } catch {
      return null;
    }
  }
  return url;
}

/** The accent an email uses for a picked colour (corrected to pass contrast on white), else null. */
export function emailAccent(color: string | null | undefined): string | null {
  const hex = normalizeHex(color);
  return hex ? brandPalette(hex, "light").accent : null;
}

function emailHeader(brand: EmailBrand | null): { header: string; accent: string | null } {
  if (!brand) return { header: "", accent: null };
  const logo = emailLogoUrl(brand.logoUrl);
  const accent = emailAccent(brand.color);
  const name = brand.name.trim();
  if (!logo && !accent) return { header: "", accent: null };
  const line = accent ? `border-bottom:3px solid ${accent};` : "";
  const inner = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(name)}" height="48" style="border:0;height:48px;width:auto;max-width:240px;display:block">`
    : name
      ? `<span style="font-size:18px;font-weight:bold;color:${accent}">${escapeHtml(name)}</span>`
      : "";
  if (!inner && !line) return { header: "", accent };
  return { header: `<div dir="rtl" style="padding:0 0 12px 0;margin:0 0 16px 0;${line}text-align:right">${inner}</div>`, accent };
}

export function emailHtml(text: string, links: readonly string[] = [], tracking: EmailTracking | null = null, brand: EmailBrand | null = null): string {
  const { header, accent } = emailHeader(brand);
  return emailDocument(header, linkedText(text, links, tracking, accent), tracking);
}

/** The text escaped, a line break per line, and only the listed https URLs (standing alone) made clickable. */
function linkedText(text: string, links: readonly string[], tracking: EmailTracking | null, accent: string | null): string {
  const urls = [...new Set(links.filter((url) => /^https:\/\/[^\s<>"']+$/.test(url)))].sort((a, b) => b.length - a.length);
  const out: string[] = [];
  let last = 0;
  let at = 0;
  while (urls.length > 0 && at < text.length) {
    let found: { index: number; url: string } | null = null;
    for (const url of urls) {
      let index = text.indexOf(url, at);
      while (index !== -1) {
        const before = index === 0 ? "" : text[index - 1];
        const after = index + url.length >= text.length ? "" : text[index + url.length];
        if ((before === "" || !LINK_BEFORE_CONTINUES.test(before)) && (after === "" || LINK_AFTER.test(after))) break;
        index = text.indexOf(url, index + 1);
      }
      if (index !== -1 && (found === null || index < found.index)) found = { index, url };
    }
    if (!found) break;
    out.push(escapeHtml(text.slice(last, found.index)));
    // EML-06: a link the composer minted a counting redirect for goes through it (the text shown stays the link itself)
    const href = tracking?.links[found.url] ?? found.url;
    out.push(`<a href="${escapeHtml(href)}"${accent ? ` style="color:${accent}"` : ""}>${escapeHtml(found.url)}</a>`);
    last = found.index + found.url.length;
    at = last;
  }
  out.push(escapeHtml(text.slice(last)));
  return out.join("").replace(/\r?\n/g, "<br>\n");
}

function emailDocument(header: string, body: string, tracking: EmailTracking | null): string {
  // EML-06, owner (782) א: the open pixel, only while the business switched counting on (the composer minted it)
  const pixel = tracking ? `<img src="${escapeHtml(tracking.open)}" width="1" height="1" alt="" style="border:0;width:1px;height:1px">` : "";
  return `<!doctype html><html lang="he" dir="rtl"><body><div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;text-align:right">${header}${body}</div>${pixel}</body></html>`;
}

/**
 * CMP-05: the HTML part of an email whose template keeps blocks, as the composer answered them filled. The text must start
 * with the blocks' text (the composer's body is the blocks' text, then the envelope); anything else, or blocks that break
 * the rule, answers null and the text-only part is used. Every text is escaped; a button is a link only when its URL is one
 * of the composer's `links` (an https link it listed), else its label and URL stay plain text.
 */
export function emailBlocksHtml(
  blocks: readonly EmailBlock[],
  text: string,
  links: readonly string[] = [],
  tracking: EmailTracking | null = null,
  brand: EmailBrand | null = null,
): string | null {
  const valid = parseEmailBlocks(blocks);
  if (!valid) return null;
  const head = emailBlocksText(valid);
  if (!text.startsWith(head)) return null;
  const { header, accent } = emailHeader(brand);
  const color = accent ?? "#1f4fd1";
  const parts = valid.map((block) => {
    switch (block.type) {
      case "heading":
        return `<h2 dir="rtl" style="font-size:22px;line-height:1.3;margin:0 0 12px 0">${escapeHtml(block.text)}</h2>`;
      case "text":
        return `<p dir="rtl" style="margin:0 0 12px 0">${escapeHtml(block.text).replace(/\r?\n/g, "<br>\n")}</p>`;
      case "button": {
        if (!links.includes(block.url) || !/^https:\/\/[^\s<>"']+$/.test(block.url)) {
          return `<p dir="rtl" style="margin:0 0 12px 0">${escapeHtml(block.label)}<br>\n${escapeHtml(block.url)}</p>`;
        }
        const href = tracking?.links[block.url] ?? block.url;
        return `<p dir="rtl" style="margin:16px 0"><a href="${escapeHtml(href)}" style="display:inline-block;padding:10px 20px;border-radius:6px;background:${color};color:#ffffff;text-decoration:none;font-weight:bold">${escapeHtml(block.label)}</a></p>`;
      }
      case "divider":
        return `<hr style="border:0;border-top:1px solid #d0d5dd;margin:16px 0">`;
    }
  });
  const rest = text.slice(head.length);
  const tail = rest.trim() === "" ? "" : `<div dir="rtl" style="margin-top:16px;font-size:13px;color:#555555">${linkedText(rest.replace(/^\s+/, ""), links, tracking, accent)}</div>`;
  return emailDocument(header, parts.join("") + tail, tracking);
}

/**
 * Review of EML-01 (finding 2): the request's time limit grows with its size (10 s, plus 2 s for every started megabyte),
 * at most RESEND_MAX_TIMEOUT_MS, so a large attachment is not cut off while it uploads.
 */
export const RESEND_MAX_TIMEOUT_MS = 40_000;
export function resendTimeoutMs(bodyBytes: number): number {
  return Math.min(RESEND_TIMEOUT_MS + 2_000 * Math.ceil(Math.max(bodyBytes, 0) / 1_048_576), RESEND_MAX_TIMEOUT_MS);
}

/** The HTML part: drawn from the blocks when the composer answered them and they match the text, else from the text. */
function htmlPart(content: LoadedEmail): string {
  const brand = content.brand ? { name: content.fromName, ...content.brand } : null;
  const fromBlocks = content.blocks ? emailBlocksHtml(content.blocks, content.text, content.links, content.tracking ?? null, brand) : null;
  return fromBlocks ?? emailHtml(content.text, content.links, content.tracking ?? null, brand);
}

const fail = (code: string, final: boolean): ProviderResult => ({ ok: false, error: `resend ${code}`, code, final });
// not sent (checked before the request, no connection made, or refused by Resend), so the count goes back
const notSent = (code: string, final: boolean): ProviderResult => ({ ok: false, error: `resend ${code}`, code, final, notSent: true });

type Log = (level: "error", event: string, fields: LogFields) => void;

export function createResendProvider(env: Env = process.env, deps: { fetch?: Fetch; log?: Log } = {}): MessagingProvider | null {
  if (!resendAccountReady(env)) return null;
  const key = `${env.RESEND_API_KEY?.trim()}`;
  const from = fromAddress(env) as string;
  const doFetch: Fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const log: Log = deps.log ?? logEvent;
  return {
    name: "resend",
    channel: "email",
    composes: true,
    // a message's text alone stays far under 1 MB (MSG-05's longest body); with files, the longest request
    worstCaseMs: (attachmentCount) => (attachmentCount > 0 ? RESEND_MAX_TIMEOUT_MS : resendTimeoutMs(1_048_576)),
    async send(message) {
      const content = message.emailContent;
      if (!content) return notSent("no_content", false);
      if (!plainEmailAddress(content.to)) return notSent("bad_address", true);
      const name = senderDisplayName(content.fromName);
      const body: Record<string, unknown> = {
        from: name ? `"${name}" <${from}>` : from,
        to: [content.to],
        subject: content.subject,
        text: content.text,
        // FLD-04 / DSN-17: the business's logo and colour (an email of the business to its customer: this composer has no other)
        html: htmlPart(content),
      };
      if (content.replyTo && plainEmailAddress(content.replyTo)) body.reply_to = content.replyTo;
      if (content.listUnsubscribe && /^https:\/\/[^\s<>]+$/.test(content.listUnsubscribe)) {
        // RFC 8058: one click from the mail program posts to our unsubscribe route
        body.headers = { "List-Unsubscribe": `<${content.listUnsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
      }
      if (content.attachments.length > 0) {
        body.attachments = content.attachments.map((file) => ({ filename: attachmentFilename(file.name), content: file.content, content_type: file.type }));
      }
      const payload = JSON.stringify(body);
      let response: Response;
      try {
        response = await doFetch(RESEND_SEND_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "Idempotency-Key": message.jobId },
          body: payload,
          signal: AbortSignal.timeout(resendTimeoutMs(Buffer.byteLength(payload, "utf8"))),
          cache: "no-store",
        });
      } catch (error) {
        if (PRE_CONNECT.has(causeCode(error) ?? "")) return notSent("network", false);
        // the request may have reached Resend: final, so it is never sent twice
        return fail(error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError") ? "unknown_timeout" : "unknown_network", true);
      }
      let answer: unknown = null;
      try {
        answer = await response.json();
      } catch {
        answer = null;
      }
      if (response.ok) {
        const id = answer && typeof answer === "object" ? (answer as Record<string, unknown>).id : undefined;
        if (typeof id === "string" && PROVIDER_ID.test(id)) return { ok: true, providerId: id };
        // accepted, but no id we can keep: the job id stands for it
        return response.status === 200 ? { ok: true, providerId: message.jobId } : fail("unknown_answer", true);
      }
      // throttled: tried again, still counted
      if (response.status === 429) return fail("http_429", false);
      // owner (7) ב: our key refused (a setting to fix): nothing was sent; the job ends at once, never tried again, and the
      // count goes back. One error line with ids only (never the address, the text or the key).
      if (response.status === 401 || response.status === 403) {
        log("error", "email.key_refused", { job_id: message.jobId, org_id: message.organizationId, status: `http_${response.status}` });
        return notSent("key_refused", true);
      }
      // the idempotency key was used already (or is in flight): it may have been sent
      if (response.status === 409 || response.status >= 500) return fail(`unknown_http_${response.status}`, true);
      // any other 4xx: Resend refused the request, nothing was sent
      return notSent(`http_${response.status}`, true);
    },
  };
}
