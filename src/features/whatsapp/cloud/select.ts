import { createFakeCloudProvider } from "./fake";
import type { WhatsAppCloudProvider } from "./types";

type Env = Record<string, string | undefined>;

/** WA-02: the Cloud API adapters by code. Only "fake" until Meta approves the app (owner (523) א). */
const ADAPTERS: Record<string, () => WhatsAppCloudProvider> = {
  fake: createFakeCloudProvider,
};

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set(["fake"]);

/**
 * The provider named by WHATSAPP_PROVIDER, or null (none configured, unknown, or the fake on a Vercel production or preview
 * deployment). No provider = no number can be connected; the webhook still takes messages for numbers already connected.
 */
export function whatsappCloudProvider(env: Env = process.env): WhatsAppCloudProvider | null {
  const name = (env.WHATSAPP_PROVIDER?.trim() ?? "").toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return ADAPTERS[name]();
}
