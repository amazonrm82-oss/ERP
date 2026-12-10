import type { AiProvider, AiRequest, AiResult } from "./types";

/**
 * AI-01: the fake provider. Calls no network and keeps nothing: it answers a fixed Hebrew line with the tier and the
 * number of words it was handed, so tests and local runs see the whole path. Chosen only by AI_PROVIDER=fake, and never
 * on a production or preview deployment (select.ts).
 */
export function createFakeAiProvider(options: { fail?: (request: AiRequest) => AiResult | null } = {}): AiProvider {
  return {
    name: "fake",
    async complete(request) {
      const failure = options.fail?.(request);
      if (failure) return failure;
      const words = request.input.split(/\s+/).filter(Boolean).length;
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
