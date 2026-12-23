import type { TiktokLead, TiktokLeadsProvider } from "./types";

/**
 * CAP-13: the fake TikTok provider. No network: it answers from the ids it is given. A token belongs to one advertiser,
 * written `fake-<advertiser id>-<anything>`, so a token of another advertiser is refused ("token_invalid"). A lead id ending
 * in 404 is gone, in 503 TikTok does not answer, in 777 TikTok limits us. Never allowed on a Vercel production or preview
 * deployment (select.ts).
 */
export function fakeTokenAdvertiser(token: string): string | null {
  return /^fake-([0-9]{1,40})-/.exec(token)?.[1] ?? null;
}

export function createFakeTiktokProvider(): TiktokLeadsProvider {
  return {
    code: "fake",
    async checkAdvertiser(advertiserId, token) {
      if (!/^[0-9]{1,40}$/.test(advertiserId)) return { ok: false, code: "not_found" };
      return fakeTokenAdvertiser(token) === advertiserId ? { ok: true } : { ok: false, code: "token_invalid" };
    },
    async fetchLead(leadId, token, advertiserId) {
      if (fakeTokenAdvertiser(token) !== advertiserId) return { ok: false, code: "token_invalid" };
      if (leadId.endsWith("404")) return { ok: false, code: "not_found" };
      if (leadId.endsWith("503")) return { ok: false, code: "provider_unavailable" };
      if (leadId.endsWith("777")) return { ok: false, code: "rate_limited" };
      const tail = leadId.slice(-7).padStart(7, "0");
      const lead: TiktokLead = {
        fields: [
          { name: "name", value: `ליד מטיקטוק ${tail.slice(-4)}` },
          { name: "email", value: `tt${tail}@example.test` },
          { name: "phone_number", value: `+97252${tail}` },
          { name: "מה מעניין אותך?", value: "שיעור ניסיון" },
        ],
        campaign_name: "קמפיין לדוגמה",
        ad_name: "מודעה לדוגמה",
      };
      return { ok: true, lead };
    },
  };
}
