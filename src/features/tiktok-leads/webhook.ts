import { tiktokWebhookRoute, type TiktokLeadsDeps } from "./core";

/**
 * CAP-13: the ONE reader of TIKTOK_APP_SECRET (lint refuses the name elsewhere). It hands the secret only to the signature
 * check of the webhook route.
 */
export function tiktokWebhook(request: Request, deps: TiktokLeadsDeps, env: Record<string, string | undefined> = process.env): Promise<Response> {
  return tiktokWebhookRoute(request, env.TIKTOK_APP_SECRET, deps);
}
