import { createAnthropicProvider } from "./anthropic";
import { createFakeAiProvider } from "./fake";
import type { AiProvider } from "./types";

type Env = Record<string, string | undefined>;

/**
 * AI-01: the one model provider, by AI_PROVIDER (fake | anthropic). An unknown or empty value is no provider, and AI
 * actions answer "not available" without taking a credit. The fake is allowed only off Vercel or on a Vercel development
 * environment (VERCEL_ENV unset or "development"), so a deployed site never shows a fake answer. The Anthropic adapter
 * without its key is no provider either (anthropic.ts).
 */
const ADAPTERS: Record<string, (env: Env) => AiProvider | null> = {
  fake: () => createFakeAiProvider(),
  anthropic: (env) => createAnthropicProvider(env),
};

const LOCAL_ONLY = new Set(["fake"]);

export function aiProviderName(env: Env = process.env): string | null {
  const name = (env.AI_PROVIDER?.trim() ?? "").toLowerCase();
  return name !== "" && Object.hasOwn(ADAPTERS, name) ? name : null;
}

export function aiProvider(env: Env = process.env): AiProvider | null {
  const name = aiProviderName(env);
  if (!name) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return ADAPTERS[name](env);
}
