/**
 * CAP-13: the TikTok Lead Generation API layer. A provider fetches one lead's answers with the advertiser's access token,
 * and checks a token when an advertiser is connected. Only the fake exists until the owner sets the keys in Vercel
 * (owner (818) א); the real adapter is one file plus one line in select.ts.
 *
 * The contract every adapter keeps (CAP-11's, review of 8 November 2026):
 * - checkAdvertiser(advertiserId, token) answers ok only when the TOKEN may act for that advertiser (the real adapter asks the
 *   advertiser info endpoint with the token and compares the answered id); any other answer is an error.
 * - fetchLead(leadId, token, advertiserId) answers ok only when the token may read that lead; a permission refusal is
 *   "token_invalid". A successful fetch verifies the connection (public.tiktok_lead_finish).
 * - Every call ends within PROVIDER_TIMEOUT_MS (the caller wraps it).
 */

export type TiktokLead = {
  fields: { name: string; value: string }[];
  campaign_name?: string;
  ad_name?: string;
};

/** Error codes the database keeps (^[a-z_]{1,40}$; never a message). */
export type TiktokErrorCode = "not_found" | "token_invalid" | "provider_unavailable" | "rate_limited";

export type TiktokLeadResult = { ok: true; lead: TiktokLead } | { ok: false; code: TiktokErrorCode };
export type TiktokCheckResult = { ok: true } | { ok: false; code: TiktokErrorCode };

export type TiktokLeadsProvider = {
  code: string;
  fetchLead(leadId: string, token: string, advertiserId: string): Promise<TiktokLeadResult>;
  checkAdvertiser(advertiserId: string, token: string): Promise<TiktokCheckResult>;
};
