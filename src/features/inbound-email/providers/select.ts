import { createFakeInboundEmailProvider } from "./fake";
import type { InboundEmailProvider, InboundEmailProviderCode } from "./types";

type Env = Record<string, string | undefined>;

/** CAP-14 / EML-03 / EML-04: the adapters by code. Only the fake is built; the real inbound adapter (Resend) waits. */
const ADAPTERS: Record<InboundEmailProviderCode, { built: boolean; create(env: Env): InboundEmailProvider }> = {
  fake: { built: true, create: (env) => createFakeInboundEmailProvider({ secret: env.FAKE_INBOUND_EMAIL_SECRET }) },
};

export { REAL_INBOUND_EMAIL_PROVIDERS } from "./real";

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set<string>(["fake"]);

/**
 * The deployment's inbound provider: INBOUND_EMAIL_PROVIDER names it. Unset, unknown or not built = none, and the webhook
 * answers 404. The fake is refused on a Vercel production or preview deployment.
 */
export function inboundEmailProvider(env: Env = process.env): InboundEmailProvider | null {
  const name = (env.INBOUND_EMAIL_PROVIDER?.trim() ?? "").toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const adapter = ADAPTERS[name as InboundEmailProviderCode];
  if (!adapter.built) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return adapter.create(env);
}

/** The inbound domain (INBOUND_EMAIL_DOMAIN): a plain lower-case host, else null (no address is shown or taken). */
export function inboundEmailDomain(env: Env = process.env): string | null {
  const domain = (env.INBOUND_EMAIL_DOMAIN?.trim() ?? "").toLowerCase();
  return /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain) ? domain : null;
}

/** Whether the deployment takes inbound email at all (a provider and a domain); booleans only for the screens. */
export function inboundEmailReady(env: Env = process.env): boolean {
  return inboundEmailProvider(env) !== null && inboundEmailDomain(env) !== null;
}
