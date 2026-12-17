import type { AdEvent, AdsProvider } from "./types";

/**
 * ADS-02 .. ADS-05: the fake ad platform. No network. A token belongs to one account, written `fake-<account id>-<anything>`,
 * so a token of another account answers "token_invalid". An event named "Fail503" is "unavailable" (the job tries again),
 * "Reject400" is "rejected" (final). The spend of a day is two made-up campaigns whose cost follows the account and the day,
 * so a re-pull of the same day answers the same numbers. It keeps the last 100 events it took, for local runs and tests.
 * Never allowed on a Vercel production or preview deployment (select.ts).
 */
export function fakeTokenAccount(token: string): string | null {
  return /^fake-([0-9]{1,40})-/.exec(token)?.[1] ?? null;
}

const sent: AdEvent[] = [];

/** The events the fake took in this process, newest last (tests and local runs only). */
export function fakeAdEventsSent(): readonly AdEvent[] {
  return sent;
}

function seed(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 100_000;
  return h;
}

export function createFakeAdsProvider(): AdsProvider {
  return {
    code: "fake",
    async checkAccount(_platform, accountId, token) {
      if (!/^[0-9]{1,40}$/.test(accountId)) return { ok: false, code: "not_found" };
      return fakeTokenAccount(token) === accountId ? { ok: true } : { ok: false, code: "token_invalid" };
    },
    async sendEvent(event, token) {
      if (fakeTokenAccount(token) !== event.accountId) return { ok: false, code: "token_invalid" };
      if (event.eventName === "Fail503") return { ok: false, code: "unavailable" };
      if (event.eventName === "Reject400") return { ok: false, code: "rejected" };
      sent.push(event);
      if (sent.length > 100) sent.shift();
      return { ok: true };
    },
    async pullSpend({ platform, accountId, day }, token) {
      if (fakeTokenAccount(token) !== accountId) return { ok: false, code: "token_invalid" };
      const base = seed(`${accountId}:${day}`);
      const prefix = platform === "meta" ? "fbc" : "gac";
      return {
        ok: true,
        rows: [
          { campaignRef: `${prefix}-100`, campaignName: "קמפיין לדוגמה", costAgorot: 10_000 + (base % 5_000) },
          { campaignRef: `${prefix}-200`, campaignName: "קמפיין חורף", costAgorot: 5_000 + (base % 3_000) },
        ],
      };
    },
  };
}
