import { describe, expect, it } from "vitest";

import { adOutcome, createAdEventHandler, parseAdEventClaim, parseAdRecorded } from "@/features/ad-platforms/event-handler";
import { createFakeAdsProvider, fakeAdEventsSent, fakeTokenAccount } from "@/features/ad-platforms/providers/fake";
import { adsProvider } from "@/features/ad-platforms/providers/select";
import { connectAccountSchema, mappingSchema } from "@/features/ad-platforms/schema";
import { createAdSpendHandler, parseAdSpendClaim, spendRowsPayload } from "@/features/ad-platforms/spend-handler";
import type { ClaimedJob } from "@/features/jobs/registry";

const ORG = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const CONN = "33333333-3333-4333-8333-333333333333";
const PULL = "44444444-4444-4444-8444-444444444444";
const HASH = "a".repeat(64);

const job = (kind: "ads.event" | "ads.spend"): ClaimedJob => ({
  id: "55555555-5555-4555-8555-555555555555",
  lease: "66666666-6666-4666-8666-666666666666",
  kind,
  organization_id: ORG,
  payload: kind === "ads.event" ? { event_id: EVENT } : { pull_id: PULL },
  attempt: 1,
});

const claim = (over: Record<string, unknown> = {}) => ({
  event_id: EVENT,
  platform: "meta",
  event_name: "Qualified",
  event_time: 1_765_000_000,
  identifier: "ml123",
  value_agorot: null,
  stage: null,
  integration_id: CONN,
  external_id: "123456",
  secret: "ps1.sealed",
  ...over,
});

describe("ad platforms: the provider layer (ADS-02..ADS-04)", () => {
  it("the fake runs only off Vercel or on development; an unknown name is none", () => {
    expect(adsProvider({ ADS_PROVIDER: "fake" })?.code).toBe("fake");
    expect(adsProvider({ ADS_PROVIDER: "fake", VERCEL_ENV: "development" })?.code).toBe("fake");
    expect(adsProvider({ ADS_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(adsProvider({ ADS_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(adsProvider({ ADS_PROVIDER: "meta" })).toBeNull();
    expect(adsProvider({})).toBeNull();
  });

  it("the fake's token belongs to one account; its spend repeats for the same day", async () => {
    const p = createFakeAdsProvider();
    expect(fakeTokenAccount("fake-123-x")).toBe("123");
    expect(await p.checkAccount("meta", "123", "fake-123-x")).toEqual({ ok: true });
    expect(await p.checkAccount("meta", "124", "fake-123-x")).toEqual({ ok: false, code: "token_invalid" });
    const a = await p.pullSpend({ platform: "google", accountId: "1234567890", day: "2026-12-01" }, "fake-1234567890-y");
    const b = await p.pullSpend({ platform: "google", accountId: "1234567890", day: "2026-12-01" }, "fake-1234567890-y");
    expect(a).toEqual(b);
    expect(a.ok && a.rows.map((r) => r.campaignRef)).toEqual(["gac-100", "gac-200"]);
  });
});

describe("ad platforms: the claim and record answers", () => {
  it("parses a good claim and refuses anything else", () => {
    expect(parseAdEventClaim(claim())).toMatchObject({ eventId: EVENT, accountId: "123456", identifier: "ml123" });
    expect(parseAdEventClaim({ refused: "consent" })).toEqual({ refused: "consent" });
    expect(parseAdEventClaim({ refused: "Not A Code" })).toBeNull();
    // owner (791) ב: an answer that carries an email or a phone, even hashed, is refused
    expect(parseAdEventClaim(claim({ email_sha256: HASH }))).toBeNull();
    expect(parseAdEventClaim(claim({ phone_sha256: null }))).toBeNull();
    expect(parseAdEventClaim(claim({ external_id: "act_123" }))).toBeNull();
    expect(parseAdEventClaim(claim({ value_agorot: -1 }))).toBeNull();
    expect(parseAdEventClaim(claim({ event_name: "שם" }))).toBeNull();
    // ADS-05: a not-relevant lead goes with the fixed code only, never the business's reason text
    expect(parseAdEventClaim(claim({ stage: "disqualified" }))).toMatchObject({ stage: "disqualified" });
    expect(parseAdEventClaim(claim({ stage: "הלקוח לא ענה" }))).toBeNull();
    expect(parseAdRecorded({ status: "sent" })).toEqual({ status: "sent" });
    expect(parseAdRecorded({ status: "failed", code: "provider" })).toEqual({ status: "failed", code: "provider" });
    expect(parseAdRecorded({ status: "failed" })).toBeNull();
    expect(parseAdSpendClaim({ pull_id: PULL, platform: "google", day: "2026-12-01", integration_id: CONN, external_id: "1234567890", secret: "s" })).toMatchObject({
      pullId: PULL,
      day: "2026-12-01",
    });
    expect(parseAdSpendClaim({ pull_id: PULL, platform: "tiktok", day: "2026-12-01", integration_id: CONN, external_id: "1", secret: "s" })).toBeNull();
  });

  it("a busy platform is tried again; a refusal is final", () => {
    expect(adOutcome({ ok: true })).toEqual({ outcome: "sent" });
    expect(adOutcome(null)).toEqual({ outcome: "retry" });
    expect(adOutcome({ ok: false, code: "unavailable" })).toEqual({ outcome: "retry" });
    expect(adOutcome({ ok: false, code: "rate_limited" })).toEqual({ outcome: "retry" });
    expect(adOutcome({ ok: false, code: "rejected" })).toEqual({ outcome: "failed", code: "rejected" });
  });

  it("the rows go to the database in its own shape", () => {
    expect(spendRowsPayload([{ campaignRef: "c-1", campaignName: "חורף", costAgorot: 5 }])).toEqual([{ campaign_ref: "c-1", campaign_name: "חורף", cost_agorot: 5 }]);
  });
});

describe("ad platforms: the two handlers", () => {
  const provider = createFakeAdsProvider();
  const opener = (expected: string) => (sealed: { secret: string; integrationId: string; externalId: string }, org: string) =>
    sealed.secret === "ps1.sealed" && org === ORG ? expected : null;

  it("sends the event with the opened token and records it sent", async () => {
    const recorded: unknown[] = [];
    const handler = createAdEventHandler({
      provider,
      claim: async () => claim(),
      record: async (_job, input) => {
        recorded.push(input);
        return { status: "sent" };
      },
      openToken: opener("fake-123456-t"),
    });
    expect(await handler(job("ads.event"))).toEqual({ status: "done" });
    expect(recorded).toEqual([{ outcome: "sent" }]);
    const last = fakeAdEventsSent().at(-1)!;
    expect(last).toMatchObject({ eventId: EVENT, identifier: "ml123", currency: "ILS" });
    // nothing of the person but hashes and the platform's own identifier
    expect(Object.keys(last).sort()).toEqual(
      ["accountId", "currency", "eventId", "eventName", "eventTime", "identifier", "platform", "stage", "valueAgorot"].sort(),
    );
  });

  it("an unreadable secret ends the event; a stale lease is a failed try; another refusal ends the job", async () => {
    const recorded: unknown[] = [];
    const base = { provider, record: async (_j: ClaimedJob, input: unknown) => (recorded.push(input), { status: "failed", code: "secret_unreadable" }) };
    expect(await createAdEventHandler({ ...base, claim: async () => claim(), openToken: () => null })(job("ads.event"))).toEqual({ status: "done" });
    expect(recorded).toEqual([{ outcome: "failed", code: "secret_unreadable" }]);
    expect(await createAdEventHandler({ ...base, claim: async () => ({ refused: "stale" }), openToken: () => "x" })(job("ads.event"))).toMatchObject({ status: "failed" });
    expect(await createAdEventHandler({ ...base, claim: async () => ({ refused: "consent" }), openToken: () => "x" })(job("ads.event"))).toEqual({ status: "done" });
    expect(await createAdEventHandler({ ...base, claim: async () => ({ email: "x" }), openToken: () => "x" })(job("ads.event"))).toMatchObject({ status: "failed" });
  });

  it("a platform that does not answer in time is tried again", async () => {
    const slow = { ...provider, sendEvent: () => new Promise<never>(() => {}) };
    const handler = createAdEventHandler({
      provider: slow,
      claim: async () => claim(),
      record: async (_job, input) => (input.outcome === "retry" ? { status: "retry" } : { status: "sent" }),
      openToken: opener("fake-123456-t"),
      timeoutMs: 5,
    });
    expect(await handler(job("ads.event"))).toMatchObject({ status: "failed", error: "platform not reached yet" });
  });

  it("the spend handler hands the day's rows to the record", async () => {
    let got: unknown = null;
    const handler = createAdSpendHandler({
      provider,
      claim: async () => ({ pull_id: PULL, platform: "meta", day: "2026-12-01", integration_id: CONN, external_id: "123456", secret: "ps1.sealed" }),
      record: async (_job, input) => {
        got = input;
        return { status: "done", rows: 2 };
      },
      openToken: opener("fake-123456-t"),
    });
    expect(await handler(job("ads.spend"))).toEqual({ status: "done" });
    expect(got).toMatchObject({ outcome: "pulled", rows: [{ campaignRef: "fbc-100" }, { campaignRef: "fbc-200" }] });
  });
});

describe("ad platforms: the forms", () => {
  it("an account id is digits; Google's ten", () => {
    const token = "EAAB" + "x".repeat(40);
    expect(connectAccountSchema.safeParse({ platform: "google", account_id: "123-456-7890", name: "חשבון", token }).success).toBe(true);
    expect(connectAccountSchema.safeParse({ platform: "google", account_id: "12345", name: "חשבון", token }).success).toBe(false);
    expect(connectAccountSchema.safeParse({ platform: "meta", account_id: "act_123", name: "חשבון", token }).success).toBe(false);
  });

  it("a status or stage mapping needs its target; an event name is Latin", () => {
    expect(mappingSchema.safeParse({ platform: "meta", trigger_kind: "deal_won", event_name: "Purchase" }).success).toBe(true);
    expect(mappingSchema.safeParse({ platform: "meta", trigger_kind: "lead_status", event_name: "Purchase" }).success).toBe(false);
    expect(mappingSchema.safeParse({ platform: "meta", trigger_kind: "deal_won", event_name: "רכישה" }).success).toBe(false);
  });
});
