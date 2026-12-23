import { googleLeadsWebhook } from "@/features/google-ads-leads/webhook-server";

// CAP-13: the Google Ads lead form webhook of one business (the hook in the path). The body's google_key is compared with
// the business's key before anything is written (src/features/google-ads-leads/webhook.ts).
export async function POST(request: Request, { params }: { params: Promise<{ hook: string }> }) {
  const { hook } = await params;
  return googleLeadsWebhook(request, hook);
}
