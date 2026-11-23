// BIL-03 (owner (461) ב): the payment-method page, by a direct server call at the click. Pure of the database and the
// session: the owner's own two definer calls (public.billing_method_begin and public.billing_method_record) come in through
// `calls`. The setup request's id is the provider's idempotency key; a token the provider answers at once is encrypted
// (INT-02) before it reaches the database. No queue and no service key.

import type { BillingProvider } from "./providers/types";

export const BILLING_METHOD_TIMEOUT_MS = 10_000;

export type StoredToken = { ciphertext: string; last4: string; exp_month: number; exp_year: number };

/** The text the binding signs; app.billing_token_bound builds the same one. */
export function tokenBindingText(requestId: string, token: StoredToken): string {
  return `mexuz-billing-token|${requestId}|${token.ciphertext}|${token.last4}|${token.exp_month}|${token.exp_year}`;
}

export type MethodCalls = {
  begin: () => Promise<{ status: string; requestId: string | null }>;
  record: (requestId: string, result: Record<string, unknown>) => Promise<string>;
};

export type MethodDeps = {
  provider: BillingProvider;
  organizationId: string;
  encrypt: (plain: string, tokenRef: string) => string;
  /** Delta review NEW-1: the server's binding of the token as stored (app.billing_token_bound); null = no secret. */
  bind: (requestId: string, token: StoredToken) => string | null;
  calls: MethodCalls;
  timeoutMs?: number;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Review 7: an https page on one of the provider's declared hosts. */
export function pageOnHosts(url: string | null, hosts: readonly string[]): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && hosts.includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Opens the setup request, asks the provider for its page, and keeps the answer. Answers the request's status. */
export async function openMethodPage(deps: MethodDeps): Promise<string> {
  const begun = await deps.calls.begin();
  // a reload of the same key answers the request as it stands
  if (begun.status !== "pending" || !begun.requestId) return begun.status;
  const requestId = begun.requestId;
  let result: Record<string, unknown>;
  try {
    const page = await withTimeout(deps.provider.createMethodPage({ requestId, organizationId: deps.organizationId }), deps.timeoutMs ?? BILLING_METHOD_TIMEOUT_MS);
    if (page === "timeout") {
      result = { ok: false, code: "timeout" };
    } else if (page.saved) {
      let ciphertext: string;
      try {
        ciphertext = deps.encrypt(page.saved.token, requestId);
      } catch {
        return deps.calls.record(requestId, { ok: false, code: "no_secret_key" });
      }
      const stored: StoredToken = { ciphertext, last4: page.saved.last4, exp_month: page.saved.expMonth, exp_year: page.saved.expYear };
      const binding = deps.bind(requestId, stored);
      if (!binding) return deps.calls.record(requestId, { ok: false, code: "no_binding_secret" });
      result = { ok: true, provider_page_id: page.providerPageId, token: { ...stored, binding } };
    } else if (!pageOnHosts(page.hostedUrl, deps.provider.pageHosts)) {
      // review 7: a page on a host the provider does not declare is never kept or shown
      result = { ok: false, code: "page_host" };
    } else {
      result = { ok: true, provider_page_id: page.providerPageId, hosted_url: page.hostedUrl };
    }
  } catch {
    result = { ok: false, code: "unreachable" };
  }
  return deps.calls.record(requestId, result);
}
