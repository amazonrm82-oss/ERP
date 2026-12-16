// ADS-02 .. ADS-05 (owner (526) א, (781) א): the contract every ad platform adapter keeps. Only the fake exists until Meta
// approves the app and Google grants API access; a real adapter (Meta Conversions API for CRM, Google's Data Manager API)
// is added beside it in select.ts without touching the handlers or the database.
//
// What leaves the system: the platform's own identifier of the person (Meta's lead id, Google's click id), SHA-256 of the
// normalized email and phone (made in the database; never the address itself, never a name), the event name, its time,
// the deal's amount and, for a lead marked not relevant (ADS-05), the fixed stage code "disqualified" (never the reason's
// text, never anything a business or a person typed into a record).
//
// Conditions every REAL adapter must meet before it is added to select.ts (review of 16 December 2026):
// 1. Dedupe on our event id. `AdEvent.eventId` is our event row's id and the ONLY idempotency key: the queue is at least
//    once (a lease can run out after the platform took the event, and the job is tried again), so the adapter MUST send it
//    as the platform's own dedupe key (Meta Conversions API: `event_id`; Google: the conversion's order id / transaction
//    id) and MUST treat the platform's "duplicate" answer as `{ ok: true }`. An adapter that cannot dedupe is not allowed.
// 2. Bind the account. `checkAccount` and every call prove that the token reaches exactly `accountId` (the account id the
//    business typed); the worker's successful send or pull then marks the connection verified in the database (CAP-11's
//    rule: one verified live connection per account across businesses). An adapter never answers ok for a token of
//    another account, and never sends to an account other than `accountId`.

export type AdPlatform = "meta" | "google";
export const AD_PLATFORMS: readonly AdPlatform[] = ["meta", "google"];

export type AdEvent = {
  platform: AdPlatform;
  /** the ad account id (Meta) or the customer id (Google) of the business's connection */
  accountId: string;
  /** our event row's id: the platform's dedupe key (condition 1 above), so a retry never counts twice */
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
  /** "disqualified" for a lead marked not relevant (ADS-05), else null; never free text */
  stage: "disqualified" | null;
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
