// AI-01: the model provider layer. A module never names a provider: it calls runAiAction (../run-server.ts), which asks
// select.ts for the one configured provider. A provider gets the text of ONE request of ONE business and answers it;
// nothing is kept between calls, so one business's data is never context for another's. A provider never logs the text,
// the answer or a key.

import type { AiModelTier } from "../actions";

export type AiRequest = {
  tier: AiModelTier;
  // fixed instructions of the action (ours, never a customer's text)
  system: string;
  // the business's text for this one request, already trimmed (newest 3,000 words and 40,000 characters)
  input: string;
  // optional cap on thinking plus the answer; the adapter's per-tier default otherwise
  maxTokens?: number;
  // BIZ-06: one image sent before the text (only card_scan and document_scan may carry it; runAiAction refuses it for any other).
  // Held in memory for this one call only: never logged, stored or written to the usage log.
  image?: AiImage;
  // BIZ-06 completion (owner (867) ב): a ONE-page PDF sent before the text (only document_scan; runAiAction refuses it for
  // any other). Cut to its first page by our server before it gets here; in memory only, never logged or stored.
  document?: AiDocument;
};

export const AI_IMAGE_MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type AiImageMediaType = (typeof AI_IMAGE_MEDIA_TYPES)[number];
export type AiImage = { mediaType: AiImageMediaType; base64: string };
export type AiDocument = { mediaType: "application/pdf"; base64: string };

/**
 * What a provider answers. `not_sent`: surely nothing ran at the provider (it never got the request, or refused it
 * before running it); only then is the credit given back. `refused`: the model declined. `provider_error` / `timeout`:
 * it may have run (the credit is kept; when unsure, keep it).
 */
export type AiResult =
  // `cut`: the answer stopped at max_tokens; the text is partial and the screen says so
  | { ok: true; text: string; model: string; inputTokens: number | null; outputTokens: number | null; cut?: boolean }
  | { ok: false; code: "not_sent" | "refused" | "provider_error" | "timeout"; model: string | null; inputTokens?: number | null; outputTokens?: number | null };

export type AiProvider = {
  name: string;
  complete(request: AiRequest): Promise<AiResult>;
};
