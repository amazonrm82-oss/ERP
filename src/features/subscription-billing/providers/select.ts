import { createFakeBillingProvider, createFakePlatformInvoiceProvider } from "./fake";
import type { BillingProvider, BillingProviderCode, PlatformInvoiceProvider } from "./types";

type Env = Record<string, string | undefined>;

// BIL-03: one adapter per provider; only the fake exists (owner (419) א). A real one (Grow) is one file and one line here,
// plus its code in the database's checks.
const ADAPTERS: Record<BillingProviderCode, { built: boolean; create(env: Env): { billing: BillingProvider; invoices: PlatformInvoiceProvider } }> = {
  fake: {
    built: true,
    create: (env) => ({
      billing: createFakeBillingProvider({ webhookSecret: env.FAKE_BILLING_WEBHOOK_SECRET?.trim() || undefined }),
      invoices: createFakePlatformInvoiceProvider(),
    }),
  },
};

const LOCAL_ONLY = new Set<string>(["fake"]);

/**
 * Mexuz's billing providers: BILLING_PROVIDER names them. Unset, unknown or not built = none, and the billing screen offers
 * no payment. The fake runs only off Vercel or on a Vercel development environment, never on production or preview.
 */
export function billingProviders(env: Env = process.env): { billing: BillingProvider; invoices: PlatformInvoiceProvider } | null {
  const name = (env.BILLING_PROVIDER?.trim() ?? "").toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const adapter = ADAPTERS[name as BillingProviderCode];
  if (!adapter.built) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return adapter.create(env);
}

export function billingProviderCode(env: Env = process.env): BillingProviderCode | null {
  return billingProviders(env)?.billing.code ?? null;
}
