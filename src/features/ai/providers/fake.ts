import type { AiProvider, AiRequest, AiResult } from "./types";

/**
 * AI-01: the fake provider. Calls no network and keeps nothing: it answers a fixed Hebrew line with the tier and the
 * number of words it was handed, so tests and local runs see the whole path. Chosen only by AI_PROVIDER=fake, and never
 * on a production or preview deployment (select.ts).
 */
/** BIZ-06: what the fake provider answers for any image (a card of a made-up person). */
export const FAKE_CARD_SCAN_ANSWER = JSON.stringify({
  fields: {
    full_name: "דנה לוי",
    first_name: "דנה",
    last_name: "לוי",
    phone: "052-1234567",
    email: "dana@example.co.il",
    company_name: "לוי שיווק",
    job_title: "מנהלת שיווק",
  },
});

export function createFakeAiProvider(options: { fail?: (request: AiRequest) => AiResult | null } = {}): AiProvider {
  return {
    name: "fake",
    async complete(request) {
      const failure = options.fail?.(request);
      if (failure) return failure;
      const words = request.input.split(/\s+/).filter(Boolean).length;
      // BIZ-06: a card scan gets a fixed, valid answer (the image itself is not read), so the whole path can be seen
      if (request.image || request.document) {
        return { ok: true, text: FAKE_CARD_SCAN_ANSWER, model: `fake-${request.tier}`, inputTokens: words, outputTokens: 20 };
      }
      return {
        ok: true,
        text: `תשובת בדיקה (${request.tier}, ${words} מילים)`,
        model: `fake-${request.tier}`,
        inputTokens: words,
        outputTokens: 5,
      };
    },
  };
}
