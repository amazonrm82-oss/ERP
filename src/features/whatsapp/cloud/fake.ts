import type { CloudOutgoing, WhatsAppCloudProvider } from "./types";

/**
 * WA-02: the fake Cloud API provider. No network: a token belongs to one phone number id, written
 * `fake-<phone number id>-<anything>`; a number id ending in 404 is unknown at Meta, in 503 Meta does not answer. Never
 * allowed on a Vercel production or preview deployment (select.ts).
 */
export function fakeTokenNumber(token: string): string | null {
  return /^fake-([0-9]{1,40})-/.exec(token)?.[1] ?? null;
}

/** WA-03 outbound: what the fake was asked to send in this process (tests only; the last 100, never logged). */
const sent: { phoneNumberId: string; message: CloudOutgoing }[] = [];
let sentCount = 0;
export function fakeCloudSent(): readonly { phoneNumberId: string; message: CloudOutgoing }[] {
  return sent;
}

export function createFakeCloudProvider(): WhatsAppCloudProvider {
  return {
    code: "fake",
    async checkNumber(phoneNumberId, token) {
      if (!/^[0-9]{1,40}$/.test(phoneNumberId) || phoneNumberId.endsWith("404")) return { ok: false, code: "not_found" };
      if (phoneNumberId.endsWith("503")) return { ok: false, code: "unavailable" };
      if (fakeTokenNumber(token) !== phoneNumberId) return { ok: false, code: "token_invalid" };
      return { ok: true, displayPhone: `+972 50-${phoneNumberId.slice(-7, -4).padStart(3, "0")}-${phoneNumberId.slice(-4).padStart(4, "0")}` };
    },
    // a number id ending in 503: Meta does not answer (nothing sent, tried again); a token of another number: refused for
    // good; a recipient ending in 0000: Meta refuses the recipient for good
    async sendMessage(phoneNumberId, token, message) {
      if (phoneNumberId.endsWith("503")) return { ok: false, code: "unavailable", final: false, notSent: true };
      if (fakeTokenNumber(token) !== phoneNumberId) return { ok: false, code: "token_invalid", final: true, notSent: true };
      if (message.to.endsWith("0000")) return { ok: false, code: "131026", final: true, notSent: true };
      sent.push({ phoneNumberId, message: { ...message } });
      if (sent.length > 100) sent.splice(0, sent.length - 100);
      sentCount += 1;
      return { ok: true, messageId: `wamid.fake-${sentCount}` };
    },
    // WA-05: a media id ending in 404 is gone, in 503 Meta does not answer, in 413 is larger than any bound; a token of
    // another number is refused; else a few fixed bytes whose type follows the id's ending (-pdf, -png, -ogg, -mp4, -svg, else jpeg)
    async downloadMedia(phoneNumberId, token, mediaId, maxBytes, signal) {
      if (signal?.aborted) return { ok: false, code: "unavailable" };
      if (mediaId.endsWith("503")) return { ok: false, code: "unavailable" };
      if (fakeTokenNumber(token) !== phoneNumberId) return { ok: false, code: "token_invalid" };
      if (mediaId.endsWith("404")) return { ok: false, code: "gone" };
      const bytes = new TextEncoder().encode(`fake media ${mediaId}`);
      if (mediaId.endsWith("413") || bytes.length > maxBytes) return { ok: false, code: "too_large" };
      const mime = mediaId.endsWith("-pdf")
        ? "application/pdf"
        : mediaId.endsWith("-png")
          ? "image/png"
          : mediaId.endsWith("-ogg")
            ? "audio/ogg"
            : mediaId.endsWith("-mp4")
              ? "video/mp4"
              : mediaId.endsWith("-svg")
                ? "image/svg+xml"
                : "image/jpeg";
      return { ok: true, bytes, mime };
    },
  };
}
