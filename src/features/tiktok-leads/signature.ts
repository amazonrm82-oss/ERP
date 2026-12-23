import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * CAP-13 (owner (818) א): the check the TikTok webhook makes before anything else. Pure: reads only what it is given and
 * never logs it.
 *
 * Header `TikTok-Signature: t=<unix seconds>,s=<hex>`, where s is the HMAC-SHA256 of `<t>.<raw body>` with the App Secret.
 * VERIFY AGAINST TIKTOK: the header's name and layout follow TikTok for Business's webhook signing as documented; the real
 * adapter confirms them once the owner sets the App Secret. A timestamp more than five minutes away from now is refused (a
 * replayed request); a missing secret, header or malformed value never matches; compared timing-safe over equal-length
 * digests.
 */
export const TIKTOK_SIGNATURE_HEADER = "tiktok-signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;

const LAYOUT = /^t=([0-9]{1,12}),s=([0-9a-f]{64})$/;

export function tiktokSignatureValid(
  rawBody: Uint8Array,
  header: string | null | undefined,
  appSecret: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const secret = appSecret?.trim() ?? "";
  const match = LAYOUT.exec((header ?? "").trim().toLowerCase());
  if (secret === "" || !match) return false;
  const stamp = Number(match[1]);
  if (!Number.isSafeInteger(stamp) || Math.abs(nowSeconds - stamp) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${match[1]}.`, "utf8").update(rawBody).digest();
  const given = Buffer.from(match[2], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
