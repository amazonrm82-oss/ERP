/**
 * LND-20 owner (339) ב: a built capability that still waits for its real provider is marked "בקרוב" on the landing page. Read
 * on the server from the provider configuration only (never a hand list of features); the page passes on booleans, never an
 * env value. Pure (env in, booleans out), and kept equal to the real selectors by tests/unit/landing-provider-readiness.test.ts,
 * which compares it with messagingProviderFor() and metaGraphProvider() (the selectors are not imported here, so the page does
 * not load every adapter). The InforU and Resend account keys are read only by their adapters (owner (318) א, EML-01): each
 * answers a boolean.
 */
import { inforuAccountReady } from "@/features/messaging/providers/inforu";
import { googleLeadsEnabled } from "@/features/google-ads-leads/enabled";
import { REAL_INBOUND_EMAIL_PROVIDERS } from "@/features/inbound-email/providers/real";
import { resendAccountReady } from "@/features/messaging/providers/resend";

type Env = Record<string, string | undefined>;

const filled = (env: Env, key: string) => (env[key]?.trim() ?? "") !== "";
const providerName = (env: Env, channel: "email" | "sms") =>
  (env[`MESSAGING_PROVIDER_${channel.toUpperCase()}`]?.trim() || env.MESSAGING_PROVIDER?.trim() || "").toLowerCase();

type Ready = (env: Env) => boolean;
/** The real (built, not fake) SMS adapters and their own "configured" check: InforU only (SMS-05). */
export const REAL_SMS_PROVIDERS: Readonly<Record<string, Ready>> = { inforu: (env) => inforuAccountReady(env) };
/** The real email adapters and their own "configured" check: Resend only (EML-01, owner (268) א). */
export const REAL_EMAIL_PROVIDERS: Readonly<Record<string, Ready>> = { resend: (env) => resendAccountReady(env) };
/** The real Meta Graph adapters: none is built yet (CAP-11 has only the fake). */
export const REAL_META_PROVIDERS: Readonly<Record<string, Ready>> = {};
/** The real card-clearing adapters for a recurring billing's automatic charge (SUB-06..SUB-09): none is built yet (only the
 * fake, usable in the database only while `recurring_charge_fake` is on), so the capability waits on the landing page. Kept
 * equal to the built, non-local-only adapters of src/features/payment-links/providers/select.ts by the unit test. */
export const REAL_CARD_CHARGE_PROVIDERS: readonly string[] = [];
/** Mexuz's own real billing adapters (BIL-03), through which SMS packs are bought (SMS-04/BIL-13): none is built yet (only the
 * fake, refused in production). Kept equal to src/features/subscription-billing/providers/select.ts by the unit test. */
export const REAL_BILLING_PROVIDERS: readonly string[] = [];
/** The real TikTok Lead Generation adapters (CAP-13): none is built yet (only the fake). Kept equal to the non-local-only
 * adapters of src/features/tiktok-leads/provider/select.ts by the unit test. */
export const REAL_TIKTOK_PROVIDERS: readonly string[] = [];
/** What the Meta webhook itself needs beside the Graph adapter (route /api/meta/leads, INT-02's key for the page token). */
export const META_WEBHOOK_KEYS = ["META_APP_SECRET", "META_VERIFY_TOKEN", "PROVIDER_SECRETS_KEY"] as const;

function realReady(table: Readonly<Record<string, Ready>>, name: string, env: Env): boolean {
  return name !== "" && Object.hasOwn(table, name) && table[name](env);
}

export type ProviderReadiness = { sms: boolean; email: boolean; meta: boolean; inboundEmail?: boolean; cardCharge?: boolean; billing?: boolean; google?: boolean; tiktok?: boolean };

export function providerReadiness(env: Env = process.env): ProviderReadiness {
  const meta = (env.META_LEADS_PROVIDER?.trim() ?? "").toLowerCase();
  return {
    sms: realReady(REAL_SMS_PROVIDERS, providerName(env, "sms"), env),
    email: realReady(REAL_EMAIL_PROVIDERS, providerName(env, "email"), env),
    meta: realReady(REAL_META_PROVIDERS, meta, env) && META_WEBHOOK_KEYS.every((key) => filled(env, key)),
    // CAP-14 / EML-03 / EML-04: a real inbound adapter (none is built yet; only the fake) and the inbound domain
    inboundEmail:
      REAL_INBOUND_EMAIL_PROVIDERS.includes((env.INBOUND_EMAIL_PROVIDER?.trim() ?? "").toLowerCase()) && filled(env, "INBOUND_EMAIL_DOMAIN"),
    // SUB-06..SUB-09: a real clearing adapter for the automatic charge (none is built; a fake never counts)
    cardCharge: REAL_CARD_CHARGE_PROVIDERS.length > 0,
    // BIL-03: a real billing adapter, without which no SMS pack can be bought (a fake never counts)
    billing: REAL_BILLING_PROVIDERS.length > 0,
    // CAP-13: Google Ads lead forms work once the owner's switch is on (enabled.ts, its only reader) and INT-02's key is set
    // (it opens each connection's stored key); TikTok needs a real adapter named by TIKTOK_LEADS_PROVIDER (none is built; its webhook secret is read only by its own webhook file)
    google: googleLeadsEnabled(env) && filled(env, "PROVIDER_SECRETS_KEY"),
    tiktok: REAL_TIKTOK_PROVIDERS.includes((env.TIKTOK_LEADS_PROVIDER?.trim() ?? "").toLowerCase()),
  };
}

/** 1056 ב: whether a customer message can go out at all (a real SMS or email provider): a capability that only works by
 * sending (NPS surveys) is named on the landing page and /features only then, never as "בקרוב". */
export function sendingReady(ready: ProviderReadiness): boolean {
  return ready.sms || ready.email;
}

/** The plan capabilities (PLAN_CAPABILITIES feature keys) that are built but wait for a provider, from the readiness. */
export function waitingForProvider(ready: ProviderReadiness): string[] {
  const out: string[] = [];
  if (!ready.meta) out.push("meta_leads");
  // an absent value (a caller that does not ask) counts as ready, so older readiness objects keep their meaning
  // SMS needs a real sender and a way to buy packs (Mexuz's billing provider)
  if (!ready.sms || ready.billing === false) out.push("sms");
  // EML-07's shared inbox rides on the same inbound email
  if (ready.inboundEmail === false) out.push("email_inbound", "shared_inbox");
  if (ready.cardCharge === false) out.push("recurring_auto_charge");
  // only ever sent by email: the daily summary and open counts of customer emails
  if (!ready.email) out.push("daily_digest", "email_tracking");
  // these go out by SMS or by email (the instant reply too, migration 021225): waiting while neither has a real provider
  if (!ready.sms && !ready.email) out.push("meeting_reminders", "review_requests", "quote_reminders", "campaigns", "nps_surveys", "instant_reply");
  return out;
}
