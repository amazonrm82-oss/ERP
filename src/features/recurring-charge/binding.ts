// SUB-07: the text a saved card's binding signs; app.recurring_token_bound builds the same one. The binding itself is made
// by src/features/subscription-billing/binding-server.ts (the only reader of BILLING_METHOD_SIGNING_SECRET).

export type StoredRecurringToken = { ciphertext: string; last4: string; exp_month: number; exp_year: number };

export function recurringTokenBindingText(organizationId: string, setupId: string, token: StoredRecurringToken): string {
  return `mexuz-recurring-token|${organizationId}|${setupId}|${token.ciphertext}|${token.last4}|${token.exp_month}|${token.exp_year}`;
}
