/**
 * WA-02 (owner (523) א): the WhatsApp Cloud API layer. A provider checks a business's access token against its phone
 * number id when the number is connected. Only the fake exists until Meta approves the app; the real adapter (Meta's Cloud
 * API directly, no middleman) is one file plus one line in select.ts. Sending (WA-04) and media (WA-05) come later.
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
};
