import "server-only";

import { createHmac } from "node:crypto";

import { tokenBindingText, type StoredToken } from "./method";

/**
 * BIL-03, delta review NEW-1: the binding of a saved token our server encrypted in this request, checked by
 * app.billing_token_bound before the owner's session may keep it. HMAC-SHA256 under a sub-key derived from the shared server
 * secret (delta review L2: HMAC-SHA256(PUSH_DISPATCH_SECRET, BINDING_LABEL); the database holds the same secret as
 * app.settings push_dispatch_secret); the owner's browser never sees it, so it cannot bind a ciphertext of its own. No
 * secret = null (nothing is kept).
 */
export const BINDING_LABEL = "mexuz-billing-binding-v1";

export function bindBillingToken(requestId: string, token: StoredToken): string | null {
  const secret = process.env.PUSH_DISPATCH_SECRET?.trim();
  if (!secret) return null;
  const subKey = createHmac("sha256", secret).update(BINDING_LABEL, "utf8").digest();
  return createHmac("sha256", subKey).update(tokenBindingText(requestId, token), "utf8").digest("hex");
}
