import "server-only";

import { createHmac } from "node:crypto";

import { recurringTokenBindingText, type StoredRecurringToken } from "@/features/recurring-charge/binding";

import { tokenBindingText, type StoredToken } from "./method";

/**
 * BIL-03, delta review NEW-1: the binding of a saved token our server encrypted in this request, checked by
 * app.billing_token_bound before the owner's session may keep it. Owner (464) ב: HMAC-SHA256 under its own secret,
 * BILLING_METHOD_SIGNING_SECRET (32 random bytes the owner makes; the database holds the same value as app.settings
 * billing_method_signing_secret); this file is its only reader (eslint.config.mjs), and PUSH_DISPATCH_SECRET is not used for
 * it. The owner's browser never sees it, so it cannot bind a ciphertext of its own. No secret, or one shorter than 32
 * characters = null (nothing is kept).
 */
export const BINDING_MIN_SECRET_LENGTH = 32;

function signingSecret(): string | null {
  // trimmed exactly as the database does (btrim of space, tab, LF and CR), so both sides agree on any value
  const secret = process.env.BILLING_METHOD_SIGNING_SECRET?.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
  return secret && secret.length >= BINDING_MIN_SECRET_LENGTH ? secret : null;
}

export function bindBillingToken(requestId: string, token: StoredToken): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  return createHmac("sha256", secret).update(tokenBindingText(requestId, token), "utf8").digest("hex");
}

/**
 * SUB-07: the binding of a customer's saved card for a recurring billing (app.recurring_token_bound), under the same secret
 * with its own text, so a binding of one kind never passes for the other. No secret = null (no card is kept).
 */
export function bindRecurringToken(organizationId: string, setupId: string, token: StoredRecurringToken): string | null {
  const secret = signingSecret();
  if (!secret) return null;
  return createHmac("sha256", secret).update(recurringTokenBindingText(organizationId, setupId, token), "utf8").digest("hex");
}
