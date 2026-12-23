/**
 * CAP-13, owner (832) א + ג: the contract for a later sweep of Google Ads leads that never reached us (Google stopped
 * resending them). Today nothing is fetched: a lead that is not taken keeps only its id and times (app.ad_lead_arrivals),
 * it is given up after 24 hours with a notice, and the owner downloads it from Google Ads. When the owner sets Google Ads
 * API keys, a real adapter implements this contract and a sweep (CAP-11's shape: claim / finish, service_role functions,
 * its own "In use" line) creates the missed leads through intake_submit's path. No schedule and no caller exist yet.
 */

export type GoogleMissedLead = {
  lead_id: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  company_name: string | null;
  message: string | null;
  campaign_id: string | null;
  adgroup_id: string | null;
  creative_id: string | null;
  gclid: string | null;
};

export type GoogleLeadsApiResult = { ok: true; leads: GoogleMissedLead[] } | { ok: false; code: "not_configured" | "token_invalid" | "provider_unavailable" };

export type GoogleLeadsApi = {
  code: string;
  /** the account's lead form submissions since a time, at most `limit` (the real adapter reads the Google Ads API) */
  listLeads(customerId: string, since: Date, limit: number): Promise<GoogleLeadsApiResult>;
};

/** Until the owner sets Google Ads API keys there is no adapter: every call answers "not_configured". */
export const googleLeadsApiNotConfigured: GoogleLeadsApi = {
  code: "none",
  async listLeads() {
    return { ok: false, code: "not_configured" };
  },
};
