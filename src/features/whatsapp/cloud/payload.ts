import { safeText } from "@/features/intake/attribution";

/**
 * WA-03 / WAB-04: what WhatsApp Cloud's webhook carries, read after the signature passed, grouped by the business number
 * (metadata.phone_number_id). Only what the database keeps is read: a message's id, sender, time, type, its text (a text
 * message, a button's or a list's reply title), the sender's profile name, and a click-to-WhatsApp ad's referral; a
 * status's id, state and error code. WA-05 (owner (769) א): a media item's Meta id, declared type and (a document's) file
 * name, its caption as the body; a location's point, with its name and address as the body. Contacts cards are kept as their
 * type only.
 * Anything else in the body is ignored. At most MAX_ITEMS messages and statuses in a post.
 */

export const MAX_ITEMS = 500;
export const MAX_BODY = 4096;

export type InboundReferral = {
  source_id?: string;
  source_type?: string;
  source_url?: string;
  headline?: string;
  ctwa_clid?: string;
};
export type InboundMessage = {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  body?: string;
  name?: string;
  referral?: InboundReferral;
  // WA-05: an image, audio, video, document or sticker: Meta's media id and the type it declares (never a URL)
  media?: InboundMedia;
  // WA-05: a location's point
  location?: { latitude: number; longitude: number };
};
export type InboundMedia = { id: string; mime_type?: string; filename?: string };
export type InboundStatus = { id: string; status: string; code?: string };
export type NumberBatch = { phoneNumberId: string; messages: InboundMessage[]; statuses: InboundStatus[] };

const ID = /^[!-~]{1,200}$/;
const NUMBER_ID = /^[0-9]{1,40}$/;
const WA_ID = /^[1-9][0-9]{7,14}$/;
const TIMESTAMP = /^[0-9]{1,12}$/;
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;
const STATUSES = new Set(["sent", "delivered", "read", "failed"]);

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null);
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | null => (typeof value === "string" ? value : typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null);
const text = (value: unknown, max: number): string | undefined => {
  const raw = str(value);
  if (raw === null) return undefined;
  const clean = safeText(raw, max);
  return clean === "" ? undefined : clean;
};

function referralOf(value: unknown): InboundReferral | undefined {
  const r = obj(value);
  if (!r) return undefined;
  const out: InboundReferral = {
    source_id: text(r.source_id, 200),
    source_type: text(r.source_type, 40),
    source_url: text(r.source_url, 2000),
    headline: text(r.headline, 200),
    ctwa_clid: text(r.ctwa_clid, 500),
  };
  const kept = Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as InboundReferral;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

export const MEDIA_TYPES = new Set(["image", "audio", "video", "document", "sticker"]);
const MIME = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,60}\/[A-Za-z0-9][A-Za-z0-9.+-]{0,60}(;[ -~]{0,60})?$/;

/** WA-05: a media item's id, declared type and a document's file name (the caption is the body). */
function mediaOf(message: Obj, type: string): InboundMedia | undefined {
  if (!MEDIA_TYPES.has(type)) return undefined;
  const m = obj(message[type]);
  const id = str(m?.id);
  if (!m || !id || !ID.test(id)) return undefined;
  const mime = str(m.mime_type);
  const filename = type === "document" ? text(m.filename, 150) : undefined;
  return { id, ...(mime && MIME.test(mime) ? { mime_type: mime } : {}), ...(filename ? { filename } : {}) };
}

/** WA-05: a location's point, only when both numbers are in range. */
function locationOf(message: Obj, type: string): { latitude: number; longitude: number } | undefined {
  if (type !== "location") return undefined;
  const l = obj(message.location);
  const latitude = l?.latitude;
  const longitude = l?.longitude;
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return undefined;
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  return { latitude, longitude };
}

/**
 * The text a message carries: a text message's body, a button's text, an interactive reply's title; WA-05: a media item's
 * caption, a location's name and address (one per line).
 */
function bodyOf(message: Obj, type: string): string | undefined {
  if (type === "text") return text(obj(message.text)?.body, MAX_BODY);
  if (type === "image" || type === "video" || type === "document") return text(obj(message[type])?.caption, MAX_BODY);
  if (type === "location") {
    const l = obj(message.location);
    const lines = [text(l?.name, 200), text(l?.address, 500)].filter((x): x is string => x !== undefined);
    return lines.length > 0 ? lines.join("\n") : undefined;
  }
  if (type === "button") return text(obj(message.button)?.text, MAX_BODY);
  if (type === "interactive") {
    const interactive = obj(message.interactive);
    return text(obj(interactive?.button_reply)?.title ?? obj(interactive?.list_reply)?.title, MAX_BODY);
  }
  return undefined;
}

/** The batches of a parsed body, or null when it is not a WhatsApp Business webhook or holds more than MAX_ITEMS items. */
export function whatsappWebhook(body: unknown): NumberBatch[] | null {
  const root = obj(body);
  if (!root || root.object !== "whatsapp_business_account" || !Array.isArray(root.entry)) return null;
  const batches = new Map<string, NumberBatch>();
  let total = 0;
  for (const entry of root.entry) {
    for (const change of arr(obj(entry)?.changes)) {
      const c = obj(change);
      if (!c || c.field !== "messages") continue;
      const value = obj(c.value);
      const phoneNumberId = str(obj(value?.metadata)?.phone_number_id);
      if (!value || !phoneNumberId || !NUMBER_ID.test(phoneNumberId)) continue;
      const batch = batches.get(phoneNumberId) ?? { phoneNumberId, messages: [], statuses: [] };
      const names = new Map<string, string>();
      for (const contact of arr(value.contacts)) {
        const waId = str(obj(contact)?.wa_id);
        const name = text(obj(obj(contact)?.profile)?.name, 200);
        if (waId && name) names.set(waId, name);
      }
      for (const raw of arr(value.messages)) {
        const m = obj(raw);
        if (!m) continue;
        const id = str(m.id);
        const from = str(m.from);
        if (!id || !ID.test(id) || !from || !WA_ID.test(from)) continue;
        total += 1;
        if (total > MAX_ITEMS) return null;
        const type = str(m.type) ?? "unknown";
        const timestamp = str(m.timestamp);
        batch.messages.push({
          id,
          from,
          type,
          ...(timestamp && TIMESTAMP.test(timestamp) ? { timestamp } : {}),
          ...(bodyOf(m, type) !== undefined ? { body: bodyOf(m, type) } : {}),
          ...(names.has(from) ? { name: names.get(from) } : {}),
          ...(referralOf(m.referral) ? { referral: referralOf(m.referral) } : {}),
          ...(mediaOf(m, type) ? { media: mediaOf(m, type) } : {}),
          ...(locationOf(m, type) ? { location: locationOf(m, type) } : {}),
        });
      }
      for (const raw of arr(value.statuses)) {
        const s = obj(raw);
        const id = str(s?.id);
        const status = str(s?.status);
        if (!s || !id || !ID.test(id) || !status || !STATUSES.has(status)) continue;
        total += 1;
        if (total > MAX_ITEMS) return null;
        const code = str(obj(arr(s.errors)[0])?.code);
        batch.statuses.push({ id, status, ...(code && CODE.test(code) ? { code } : {}) });
      }
      batches.set(phoneNumberId, batch);
    }
  }
  return [...batches.values()].filter((b) => b.messages.length > 0 || b.statuses.length > 0);
}
