import { createFakeInvoiceProvider } from "./fake";
import { morningBase } from "./morning-env";
import type { InvoiceProvider } from "./types";

type Env = Record<string, string | undefined>;

/**
 * DOC-06: the invoice adapters, by provider code: the fake, and Morning (owner, 23 November 2026), whose per-business key
 * is stored encrypted (INT-02) and handed to the worker only by its two claims. A new provider is one adapter file plus one
 * line here.
 */
type Adapter = {
  built: boolean;
  /** DOC-06: made per business from that business's own key (INT-02); `create` is never called for it */
  perBusiness?: boolean;
  /** Whether this deployment's env lets the adapter run (Morning: sandbox only, morning-env.ts) */
  envOk?(env: Env): boolean;
  create(env: Env): InvoiceProvider | null;
};

const ADAPTERS: Record<string, Adapter> = {
  fake: { built: true, create: () => createFakeInvoiceProvider() },
  // DOC-06 (owner, 23 November 2026): Morning, per business; the worker and the connect action make it from the business's
  // decrypted key (source-server.ts, actions.ts). Sandbox only until the owner decides production (morning-env.ts).
  morning: { built: true, perBusiness: true, envOk: (env) => morningBase(env).ok, create: () => null },
};

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set(["fake"]);

/**
 * The provider this deployment offers businesses: INVOICE_PROVIDER, else none. An unknown or unbuilt code is none. The fake
 * is allowed only off Vercel or on a Vercel development environment (VERCEL_ENV unset or "development"): refused on
 * production and on preview, so the live site never records a document a fake "issued" (owner (270) (1) א: hidden in
 * production). No provider = the whole feature is hidden (settings section, issue button, issue page).
 */
function offeredAdapter(env: Env): { name: string; adapter: Adapter } | null {
  const name = (env.INVOICE_PROVIDER?.trim() ?? "").toLowerCase();
  const adapter = name !== "" && Object.hasOwn(ADAPTERS, name) ? ADAPTERS[name] : undefined;
  if (!adapter || !adapter.built) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  if (adapter.envOk && !adapter.envOk(env)) return null;
  return { name, adapter };
}

/**
 * The provider for every business (the fake), or null. A per-business provider (Morning) is never made here: it needs the
 * business's own key, so the worker asks source-server.ts and the connect action makes it from the key just typed.
 */
export function invoiceProviderFor(env: Env = process.env): InvoiceProvider | null {
  const offered = offeredAdapter(env);
  if (!offered || offered.adapter.perBusiness) return null;
  return offered.adapter.create(env);
}

/** The provider's code, or null: what screens ask before they show anything of the feature. */
export function invoiceProviderName(env: Env = process.env): string | null {
  const offered = offeredAdapter(env);
  if (!offered) return null;
  return offered.adapter.perBusiness ? offered.name : (offered.adapter.create(env)?.name ?? null);
}

/** DOC-06: whether the offered provider is made per business from its own key (the settings screen shows the key form). */
export function invoiceProviderPerBusiness(env: Env = process.env): boolean {
  return offeredAdapter(env)?.adapter.perBusiness === true;
}
