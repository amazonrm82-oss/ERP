import type { WhatsAppCloudProvider } from "./types";

/**
 * WA-02: the fake Cloud API provider. No network: a token belongs to one phone number id, written
 * `fake-<phone number id>-<anything>`; a number id ending in 404 is unknown at Meta, in 503 Meta does not answer. Never
 * allowed on a Vercel production or preview deployment (select.ts).
 */
export function fakeTokenNumber(token: string): string | null {
  return /^fake-([0-9]{1,40})-/.exec(token)?.[1] ?? null;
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
  };
}
