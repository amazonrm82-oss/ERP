import { billingWebhook } from "@/features/subscription-billing/webhook-server";

// BIL-03 (owner (419) א): Mexuz's clearing provider's webhook for the businesses' subscriptions, one per provider. Refused
// (401) before the database unless the provider's signature is valid (src/features/subscription-billing/webhook.ts); the body
// is never logged.
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  return billingWebhook(request, provider);
}
