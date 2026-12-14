import { whatsappVerify, whatsappWebhookPost } from "@/features/whatsapp/cloud/webhook-server";

// WA-03: the WhatsApp Cloud webhook. GET = Meta's subscription check (the verify token is a secret); POST = messages and
// delivery statuses, refused before the database unless X-Hub-Signature-256 is valid (src/features/whatsapp/cloud/webhook.ts).
export async function GET(request: Request) {
  return whatsappVerify(request);
}

export async function POST(request: Request) {
  return whatsappWebhookPost(request);
}
