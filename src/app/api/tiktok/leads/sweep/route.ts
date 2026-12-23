import { tiktokLeadsSweep } from "@/features/tiktok-leads/webhook-server";

// CAP-13: woken by the database (app.wake_tiktok_lead_sweep, pg_cron every 5 minutes) while a TikTok lead waits to be
// fetched again. Secret in the Authorization header.
export async function POST(request: Request) {
  return tiktokLeadsSweep(request);
}
