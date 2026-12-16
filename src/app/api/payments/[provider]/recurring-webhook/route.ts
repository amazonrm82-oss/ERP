import { recurringChargeWebhook } from "@/features/recurring-charge/webhook-server";

// SUB-06/07: the clearing provider's recurring-charge webhook (a saved card, a charge's outcome), one per provider. Refused
// (401) before the database unless the provider's signature is valid (src/features/recurring-charge/webhook.ts); the body is
// never logged.
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  return recurringChargeWebhook(request, provider);
}
