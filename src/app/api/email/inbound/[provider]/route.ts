import { inboundEmailPost } from "@/features/inbound-email/webhook-server";

// CAP-14 / EML-03 / EML-04: the inbound email webhook of the configured provider (INBOUND_EMAIL_PROVIDER; any other provider
// answers 404). Refused (401) before the database unless the adapter's signature over the exact body is valid
// (src/features/inbound-email/webhook.ts).
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  return inboundEmailPost(request, provider);
}
