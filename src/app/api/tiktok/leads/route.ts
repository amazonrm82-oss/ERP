import { tiktokLeadsWebhook } from "@/features/tiktok-leads/webhook-server";

// CAP-13: the TikTok Lead Generation webhook. Refused before the database unless the signature is valid
// (src/features/tiktok-leads/core.ts).
export async function POST(request: Request) {
  return tiktokLeadsWebhook(request);
}
