import { logEvent, type LogFields, type LogLevel } from "@/lib/log";

import type { AiModelTier } from "../actions";
import type { AiProvider, AiRequest, AiResult } from "./types";

type Env = Record<string, string | undefined>;

/**
 * AI-01 (owner (520) א): Anthropic Claude through the Messages API, for one Mexuz platform account. THIS FILE IS THE ONLY
 * READER of the account's settings (eslint, tests/unit/ai-layer.test.ts):
 *   ANTHROPIC_API_KEY   the account's API key, set by the owner in Vercel (server only, never NEXT_PUBLIC_)
 *   AI_MODEL_SHORT      optional: the model of short actions (default ANTHROPIC_DEFAULT_MODELS.short, owner (692) ג)
 *   AI_MODEL_SUMMARY    optional: the model of summaries (default ANTHROPIC_DEFAULT_MODELS.summary)
 * Without a key there is no adapter (null): AI actions answer "not available" and take no credit.
 *
 * The call (POST https://api.anthropic.com/v1/messages, headers x-api-key, anthropic-version, content-type), every
 * field checked against the claude-api skill (10 December 2026; review M1):
 *   {model, max_tokens, system, messages: [{role: "user", content: <the text>}], output_config: {effort}}
 *   - BIZ-06 (card_scan and document_scan only): content is [{type: "image", source: {type: "base64", media_type, data}}, {type: "text",
 *     text}], the image block before the text (claude-api skill, 14 December 2026); the image is never logged;
 *   - BIZ-06 completion (document_scan only, owner (867) ב): a one-page PDF as [{type: "document", source: {type: "base64",
 *     media_type: "application/pdf", data}}, {type: "text", text}] (claude-api skill, 24 December 2026), never logged;
 *   - no `thinking` field: on the 5.5 models omitting it runs adaptive thinking (the mode both accept at every effort);
 *   - short tier (Haiku 5.5): effort "low" (thinks briefly or not at all on simple requests), max_tokens 8,000, 30 s;
 *   - summary tier (Sonnet 5.5): effort "medium", max_tokens 16,000 (thinking counts toward it), 60 s;
 *   - no temperature/top_p/top_k (a 400 on API version 2026-10-21) and no prefill;
 *   - Sonnet 5.5 only: `fallbacks: "default"` with header `anthropic-beta: server-side-fallback-2026-07-01` (the
 *     skill's default for that model: the API itself re-runs a "cyber" / "frontier_llm" decline on Claude Sonnet 5 in
 *     the same call). Haiku 5.5 has no server-side fallback.
 * Each call is on its own: no thread, no stored conversation, no file, no cache shared across businesses, so one
 * business's text is never context for another's. Anthropic does not train on API data. Content is read by block type
 * (thinking and fallback blocks skipped, text blocks joined); usage.input_tokens / output_tokens go to the log.
 * stop_reason "refusal" = refused; "max_tokens" with text = ok and cut (the answer is partial and the screen says so);
 * with no text = provider_error.
 * Outcomes (review L1): `not_sent` (the credit goes back) only when surely nothing ran: a failure before a connection
 * was made (DNS, connection refused, TLS, connect timeout), a 4xx other than 408/429, or 529 (overloaded). The timeout =
 * timeout; 408, 429, other 5xx, an unreadable answer, or a network error that may have come after the request was sent =
 * provider_error (the credit is kept; when unsure, keep it). The text, the answer and the key are never logged: one
 * redacted line with our code and the status only.
 */

/** The current Haiku and Sonnet model ids (claude-api skill, 10 December 2026). */
export const ANTHROPIC_DEFAULT_MODELS: Record<AiModelTier, string> = {
  short: "claude-haiku-5-5",
  summary: "claude-sonnet-5-5",
};
export const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2026-10-21";
export const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Per tier: effort, the max_tokens default (thinking plus the answer) and the timeout. */
export const ANTHROPIC_TIER_SETTINGS: Record<AiModelTier, { effort: "low" | "medium"; maxTokens: number; timeoutMs: number }> = {
  short: { effort: "low", maxTokens: 8_000, timeoutMs: 30_000 },
  summary: { effort: "medium", maxTokens: 16_000, timeoutMs: 60_000 },
};

/** The models that get `fallbacks: "default"` (the skill lists the scalar form for claude-sonnet-5-5). */
const FALLBACK_MODELS = new Set(["claude-sonnet-5-5"]);

/**
 * Error codes of a fetch that failed before a connection was made, so nothing reached the provider. Any other failure
 * may have come after the request was sent.
 */
const BEFORE_CONNECTION_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

const MODEL_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/** A tier's model: the env override when it is a plain model id, else the default. */
export function anthropicModelFor(tier: AiModelTier, env: Env): string {
  const override = (tier === "short" ? env.AI_MODEL_SHORT : env.AI_MODEL_SUMMARY)?.trim() ?? "";
  return MODEL_ID.test(override) ? override : ANTHROPIC_DEFAULT_MODELS[tier];
}

/** Whether the account key is set (booleans only; for readiness screens). */
export function anthropicAccountReady(env: Env = process.env): boolean {
  return (env.ANTHROPIC_API_KEY?.trim() ?? "") !== "";
}

/** The request body of one call (pure; the unit test compares it). */
export function anthropicRequestBody(request: AiRequest, model: string): Record<string, unknown> {
  const tier = ANTHROPIC_TIER_SETTINGS[request.tier];
  const body: Record<string, unknown> = {
    model,
    max_tokens: request.maxTokens ?? tier.maxTokens,
    system: request.system,
    // BIZ-06: an image goes as a base64 image block before the text block (claude-api skill, Vision: base64 source)
    messages: [
      {
        role: "user",
        content: request.image
          ? [
              { type: "image", source: { type: "base64", media_type: request.image.mediaType, data: request.image.base64 } },
              { type: "text", text: request.input },
            ]
          : request.document
            ? [
                { type: "document", source: { type: "base64", media_type: request.document.mediaType, data: request.document.base64 } },
                { type: "text", text: request.input },
              ]
            : request.input,
      },
    ],
    output_config: { effort: tier.effort },
  };
  if (FALLBACK_MODELS.has(model)) body.fallbacks = "default";
  return body;
}

/** Whether a thrown fetch error surely happened before a connection (only then nothing ran at the provider). */
export function failedBeforeConnection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && BEFORE_CONNECTION_CODES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

type Deps = { fetch?: typeof fetch; log?: (level: LogLevel, event: string, fields: LogFields) => void; timeoutMs?: number };

function tokens(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export function createAnthropicProvider(env: Env = process.env, deps: Deps = {}): AiProvider | null {
  const key = env.ANTHROPIC_API_KEY?.trim() ?? "";
  if (key === "") return null;
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? logEvent;

  return {
    name: "anthropic",
    async complete(request: AiRequest): Promise<AiResult> {
      const model = anthropicModelFor(request.tier, env);
      const timeoutMs = deps.timeoutMs ?? ANTHROPIC_TIER_SETTINGS[request.tier].timeoutMs;
      const payload = anthropicRequestBody(request, model);
      const headers: Record<string, string> = {
        "x-api-key": key,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "content-type": "application/json",
      };
      if ("fallbacks" in payload) headers["anthropic-beta"] = ANTHROPIC_FALLBACK_BETA;

      let response: Response;
      try {
        response = await doFetch(ANTHROPIC_API_URL, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(timeoutMs),
          cache: "no-store",
        });
      } catch (error) {
        const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
        // a timeout may have run at the provider (kept); a network failure is not_sent only when it surely came before a
        // connection (DNS, connection refused, TLS); anything else may have reached it, so the credit is kept
        const code = timedOut ? "timeout" : failedBeforeConnection(error) ? "not_sent" : "provider_error";
        log("warn", "ai.provider_failed", { code });
        return { ok: false, code, model };
      }

      if (!response.ok) {
        const status = response.status;
        // 529 = overloaded, nothing ran; 408, 429 and other 5xx may have run (kept); any other 4xx was refused unrun
        const code = status === 529 ? "not_sent" : status === 408 || status === 429 || status >= 500 ? "provider_error" : "not_sent";
        log("warn", "ai.provider_failed", { code, status: `http_${status}` });
        return { ok: false, code, model };
      }

      let data: unknown;
      try {
        data = await response.json();
      } catch {
        log("warn", "ai.provider_failed", { code: "provider_error", status: `http_${response.status}` });
        return { ok: false, code: "provider_error", model };
      }
      const message = (data ?? {}) as { model?: unknown; content?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown }; stop_reason?: unknown };
      const usedModel = typeof message.model === "string" && MODEL_ID.test(message.model) ? message.model : model;
      const inputTokens = tokens(message.usage?.input_tokens);
      const outputTokens = tokens(message.usage?.output_tokens);
      if (message.stop_reason === "refusal") {
        return { ok: false, code: "refused", model: usedModel, inputTokens, outputTokens };
      }
      const blocks = Array.isArray(message.content) ? message.content : [];
      const text = blocks
        .filter((b): b is { type: "text"; text: string } => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
        .map((b) => b.text)
        .join("")
        .trim();
      const cut = message.stop_reason === "max_tokens";
      if (text === "") {
        log("warn", "ai.provider_failed", { code: cut ? "max_tokens" : "provider_error", status: `http_${response.status}` });
        return { ok: false, code: "provider_error", model: usedModel, inputTokens, outputTokens };
      }
      return { ok: true, text, model: usedModel, inputTokens, outputTokens, cut };
    },
  };
}
