import { bearerSecretMatches } from "@/lib/shared-secret";

import { tiktokSweepCore, type TiktokLeadsDeps } from "./core";

/** CAP-13: the TikTok sweep, woken by the database (app.wake_tiktok_lead_sweep) with the shared secret, checked first. */
export async function tiktokSweep(request: Request, deps: TiktokLeadsDeps, env: Record<string, string | undefined> = process.env): Promise<Response> {
  const secret = env.PUSH_DISPATCH_SECRET?.trim();
  const noStore = { "Cache-Control": "no-store" };
  if (!secret) return Response.json({ error: "not configured" }, { status: 503, headers: noStore });
  if (!bearerSecretMatches(request.headers.get("authorization"), secret)) return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  return tiktokSweepCore(deps);
}
