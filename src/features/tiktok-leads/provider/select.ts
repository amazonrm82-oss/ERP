import { createFakeTiktokProvider } from "./fake";
import type { TiktokLeadsProvider } from "./types";

type Env = Record<string, string | undefined>;

/** CAP-13: the TikTok adapters by code. Only "fake" until the owner sets the keys in Vercel (owner (818) א). */
const ADAPTERS: Record<string, () => TiktokLeadsProvider> = {
  fake: createFakeTiktokProvider,
};

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set(["fake"]);

/**
 * The provider named by TIKTOK_LEADS_PROVIDER, or null (none configured, unknown, or the fake on a Vercel production or
 * preview deployment). No provider = the webhook still records the lead ids, and they wait for the sweep.
 */
export function tiktokLeadsProvider(env: Env = process.env): TiktokLeadsProvider | null {
  const name = (env.TIKTOK_LEADS_PROVIDER?.trim() ?? "").toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return ADAPTERS[name]();
}
