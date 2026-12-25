/**
 * WA-02 (owner (523) א): the WhatsApp Cloud API layer. A provider checks a business's access token against its phone
 * number id when the number is connected, and (WA-03 outbound, owner (760) א) sends one message the OPS-04 worker's
 * composer answered. Only the fake exists until Meta approves the app; the real adapter (Meta's Cloud API directly, no
 * middleman) is one file plus one line in select.ts. WA-05 (owner (769) א): an inbound media item is downloaded by its id.
 */

/** Error codes the screen maps to Hebrew (never a provider message). */
export type CloudErrorCode = "token_invalid" | "not_found" | "unavailable";

export type CloudNumberResult = { ok: true; displayPhone: string | null } | { ok: false; code: CloudErrorCode };

/**
 * The contract every adapter keeps:
 * - checkNumber(phoneNumberId, token) answers ok only when the TOKEN may use that phone number id (the real adapter asks
 *   `GET /<phone number id>?fields=display_phone_number` with the token; a permission refusal is "token_invalid", an
 *   unknown id "not_found"), with the number as Meta shows it.
 * - Every call ends within PROVIDER_TIMEOUT_MS (the caller wraps it).
 */
export type WhatsAppCloudProvider = {
  code: string;
  checkNumber(phoneNumberId: string, token: string): Promise<CloudNumberResult>;
  /**
   * WA-03 outbound: sends one message from the business's number (`POST /<phone number id>/messages` with the token): free
   * text, or an approved template by its name and language with its body values in order. ok = Meta took it (its wamid);
   * notSent = it surely never reached Meta (no connection, refused before sending); any answer that may have reached Meta
   * and was not read is final and never sent again (code unknown_*).
   */
  sendMessage(phoneNumberId: string, token: string, message: CloudOutgoing): Promise<CloudSendResult>;
  /**
   * WA-05 (owner (769) א): downloads an inbound media item the business's number received (`GET /<media id>` with the token
   * for its short-lived address, then that address with the token), never more than maxBytes (a larger file is refused
   * without reading it all). ok = the bytes and the type Meta names; `gone` (Meta no longer holds it) and `too_large` are
   * final; `token_invalid` is final; `unavailable` may be tried again.
   */
  /** `signal` aborts the download (the handler's time limit); an aborted call may reject. */
  downloadMedia(phoneNumberId: string, token: string, mediaId: string, maxBytes: number, signal?: AbortSignal): Promise<CloudMediaResult>;
};

export type CloudMediaResult =
  | { ok: true; bytes: Uint8Array; mime: string }
  | { ok: false; code: "gone" | "too_large" | "token_invalid" | "unavailable" };

export type CloudOutgoing =
  | { to: string; kind: "text"; text: string }
  // owner (884) ב: a meeting message's URL button: the dynamic suffix (the customer's change or cancel link token). A real
  // adapter submits the template's button as URL meetingLinkButtonUrl(site) and sends this as the button's parameter
  // (component "button", sub_type "url", index 0); the fake only records it
  | { to: string; kind: "template"; templateName: string; language: string; variables: string[]; buttonUrlSuffix?: string };

export type CloudSendResult =
  | { ok: true; messageId: string }
  | { ok: false; code: string; final: boolean; notSent: boolean };
