// ADS-02 .. ADS-05 (owner (526) א, (781) א): the contract every ad platform adapter keeps. Only the fake exists until Meta
// approves the app and Google grants API access; a real adapter (Meta Conversions API for CRM, Google's Data Manager API)
// is added beside it in select.ts without touching the handlers or the database.
//
// What leaves the system: the platform's own identifier of the person (Meta's lead id, Google's click id), SHA-256 of the
// normalized email and phone (made in the database; never the address itself, never a name), the event name, its time,
// the deal's amount and, for a lead marked not relevant (ADS-05), the reason as the event's stage.

export type AdPlatform = "meta" | "google";
export const AD_PLATFORMS: readonly AdPlatform[] = ["meta", "google"];

export type AdEvent = {
  platform: AdPlatform;
  /** the ad account id (Meta) or the customer id (Google) of the business's connection */
  accountId: string;
  /** our event row's id: the platform's dedupe key, so a retry never counts twice */
  eventId: string;
  eventName: string;
  /** seconds since the epoch */
  eventTime: number;
  /** Meta's lead id or Google's gclid */
  identifier: string;
  emailSha256: string | null;
  phoneSha256: string | null;
  valueAgorot: number | null;
  currency: "ILS";
  stage: string | null;
};

export type AdErrorCode = "token_invalid" | "rejected" | "unavailable" | "rate_limited";
export type AdSendResult = { ok: true } | { ok: false; code: AdErrorCode };

export type AdSpendRow = { campaignRef: string; campaignName: string; costAgorot: number };
export type AdSpendResult = { ok: true; rows: AdSpendRow[] } | { ok: false; code: AdErrorCode };

export type AdAccountCheck = { ok: true } | { ok: false; code: AdErrorCode | "not_found" };

export type AdsProvider = {
  code: string;
  /** proves the token reaches the account (the connect screen asks it before storing the token) */
  checkAccount(platform: AdPlatform, accountId: string, token: string, signal?: AbortSignal): Promise<AdAccountCheck>;
  sendEvent(event: AdEvent, token: string, signal?: AbortSignal): Promise<AdSendResult>;
  /** one day's spend of the account per campaign, before VAT, in agorot */
  pullSpend(input: { platform: AdPlatform; accountId: string; day: string }, token: string, signal?: AbortSignal): Promise<AdSpendResult>;
};
