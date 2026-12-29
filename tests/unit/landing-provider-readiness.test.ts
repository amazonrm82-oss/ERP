import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { META_WEBHOOK_KEYS, providerReadiness, REAL_BILLING_PROVIDERS, REAL_CARD_CHARGE_PROVIDERS, REAL_TIKTOK_PROVIDERS, waitingForProvider } from "@/features/landing/provider-readiness";
import { adSourceNode, hebrewList, leadSourcesSentence } from "@/features/landing/ad-sources";
import { HIGHLIGHTED_PLAN_KEY, pricingFootnote, SOON_LINE } from "@/features/landing/pricing";
import { metaGraphProvider } from "@/features/meta-leads/graph/select";
import { messagingProviderFor } from "@/features/messaging/providers/select";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";

// owner (339) ב: a built capability is "בקרוב" on the landing page while its real provider is not configured, judged from the
// provider configuration exactly as the senders judge it.
const NAMES = ["", "fake", "inforu", "sms4free", "resend", "sendgrid", "twilio", "graph", "meta", "INFORU"];
// the adapter's own key names (tests may write them; the lint rule covers src/)
const KEYS = { INFORU_USERNAME: "u", INFORU_API_TOKEN: "t", INFORU_SENDER: "Mexuz", RESEND_API_KEY: "re_x", RESEND_FROM: "noreply@mexuz.test" };

describe("landing: capabilities waiting for a provider (owner (339) ב)", () => {
  it("SMS and email readiness equal the real selector (a real adapter with its keys, never the fake)", () => {
    for (const name of NAMES) {
      for (const withKeys of [false, true]) {
        for (const vercel of ["", "production"]) {
          for (const shape of ["channel", "shared"] as const) {
            const env: Record<string, string> = { ...(withKeys ? KEYS : {}), VERCEL_ENV: vercel };
            if (shape === "channel") {
              env.MESSAGING_PROVIDER_SMS = name;
              env.MESSAGING_PROVIDER_EMAIL = name;
            } else env.MESSAGING_PROVIDER = name;
            const real = (channel: "sms" | "email") => messagingProviderFor(channel, env) !== null && name.toLowerCase() !== "fake";
            const ready = providerReadiness(env);
            expect(ready.sms, `${name} ${withKeys} ${vercel} ${shape}`).toBe(real("sms"));
            expect(ready.email, `${name} ${withKeys} ${vercel} ${shape}`).toBe(real("email"));
          }
        }
      }
    }
    expect(providerReadiness({ MESSAGING_PROVIDER_SMS: "inforu", ...KEYS }).sms).toBe(true);
    expect(providerReadiness({ MESSAGING_PROVIDER_SMS: "inforu", INFORU_USERNAME: "u" }).sms).toBe(false);
    // EML-01: Resend with its key and a plain sender address
    expect(providerReadiness({ MESSAGING_PROVIDER_EMAIL: "resend", ...KEYS }).email).toBe(true);
    expect(providerReadiness({ MESSAGING_PROVIDER_EMAIL: "resend", RESEND_API_KEY: "re_x", RESEND_FROM: "not an address" }).email).toBe(false);
  });

  it("Meta is ready only with a real Graph adapter and the webhook's keys (only the fake exists today)", () => {
    const keys = Object.fromEntries(META_WEBHOOK_KEYS.map((k) => [k, "x"]));
    for (const name of NAMES) {
      const env = { META_LEADS_PROVIDER: name, ...keys };
      const real = metaGraphProvider(env) !== null && name.toLowerCase() !== "fake";
      expect(providerReadiness(env).meta, name).toBe(real);
    }
  });

  it("marks the capabilities that wait while nothing is configured, and only booleans leave the server", () => {
    const waiting = waitingForProvider(providerReadiness({}));
    expect(waiting.sort()).toEqual(
      [
        "campaigns",
        "daily_digest",
        "email_inbound",
        "email_tracking",
        "instant_reply",
        "meeting_reminders",
        "meta_leads",
        "nps_surveys",
        "quote_reminders",
        "recurring_auto_charge",
        "review_requests",
        "shared_inbox",
        "sms",
      ].sort(),
    );
    for (const feature of waiting) expect(PLAN_CAPABILITIES.some((c) => c.feature === feature && c.built)).toBe(true);
    // the automatic card charge has no real clearing adapter (only the fake), whatever the env says
    expect(providerReadiness({ RECURRING_CHARGE_PROVIDER: "fake", PAYMENT_LINKS_PROVIDER: "fake" }).cardCharge).toBe(false);
    expect(providerReadiness({ BILLING_PROVIDER: "fake" }).billing).toBe(false);
    expect(waitingForProvider({ sms: true, email: true, meta: true })).toEqual([]);
    expect(waitingForProvider({ sms: true, email: false, meta: true })).toEqual(["daily_digest", "email_tracking"]);
    expect(waitingForProvider({ sms: false, email: true, meta: true })).toEqual(["sms"]);
    expect(waitingForProvider({ sms: false, email: false, meta: true })).toContain("instant_reply");
    // SMS packs are bought through Mexuz's billing provider: without a real one, SMS waits even with a real sender
    expect(waitingForProvider({ sms: true, email: true, meta: true, billing: false })).toEqual(["sms"]);
    expect(waitingForProvider({ sms: true, email: true, meta: true, inboundEmail: false, cardCharge: false })).toEqual([
      "email_inbound",
      "shared_inbox",
      "recurring_auto_charge",
    ]);
    const page = readFileSync(path.join(process.cwd(), "src/app/page.tsx"), "utf8");
    expect(page).toContain("const readiness = providerReadiness();");
    expect(page).toContain("waitingForProvider(readiness)");
    expect(page).toContain("<Faq smsPacksOpen={readiness.billing !== false} />");
    expect(page).not.toMatch(/process\.env/);
  });

  it("the real card-charge and billing lists equal the built adapters that may run in production", () => {
    // read as text: the selectors are not imported by the page, and importing them here would load every adapter
    const realAdapters = (file: string) => {
      const text = readFileSync(path.join(process.cwd(), file), "utf8");
      const local = new Set([...(text.match(/LOCAL_ONLY = new Set<string>\(\[([^\]]*)\]\)/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]));
      const adapters = [...text.matchAll(/^\s{2}(\w+):\s*\{\s*built:\s*(true|false)/gm)];
      expect(adapters.length, file).toBeGreaterThan(0);
      return adapters.filter((m) => m[2] === "true" && !local.has(m[1])).map((m) => m[1]).sort();
    };
    expect([...REAL_CARD_CHARGE_PROVIDERS].sort()).toEqual(realAdapters("src/features/payment-links/providers/select.ts"));
    expect([...REAL_BILLING_PROVIDERS].sort()).toEqual(realAdapters("src/features/subscription-billing/providers/select.ts"));
  });

  it("1052: Google is ready only by the owner's switch, TikTok only with a real adapter (only the fake exists)", () => {
    expect(providerReadiness({}).google).toBe(false);
    expect(providerReadiness({ GOOGLE_ADS_LEADS_ENABLED: "on", PROVIDER_SECRETS_KEY: "k" }).google).toBe(true);
    // the per-business key is stored sealed with INT-02's key: without it no connection can be checked
    expect(providerReadiness({ GOOGLE_ADS_LEADS_ENABLED: "on" }).google).toBe(false);
    expect(providerReadiness({ GOOGLE_ADS_LEADS_ENABLED: "yes" }).google).toBe(false);
    expect(providerReadiness({ TIKTOK_LEADS_PROVIDER: "fake" }).tiktok).toBe(false);
    const text = readFileSync(path.join(process.cwd(), "src/features/tiktok-leads/provider/select.ts"), "utf8");
    const local = new Set([...(text.match(/LOCAL_ONLY = new Set(?:<string>)?\(\[([^\]]*)\]\)/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    const block = text.slice(text.indexOf("const ADAPTERS"), text.indexOf("};", text.indexOf("const ADAPTERS")));
    const names = [...block.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    expect([...REAL_TIKTOK_PROVIDERS].sort()).toEqual(names.filter((n) => !local.has(n)).sort());
    const page = readFileSync(path.join(process.cwd(), "src/app/page.tsx"), "utf8");
    expect(page).toContain("const ads = { meta: readiness.meta, google: readiness.google === true, tiktok: readiness.tiktok === true };");
  });

  it("1052: the sources sentence and the flow node say \"בקרוב\" only for platforms that are not ready", () => {
    const none = { meta: false, google: false, tiktok: false };
    expect(leadSourcesSentence(none)).toBe("טופס לאתר, קוד QR, כרטיס ביקור דיגיטלי, דף קביעת תור, ובקרוב פייסבוק ואינסטגרם, Google ו-TikTok.");
    expect(adSourceNode(none)).toEqual({ sub: "טופסי לידים, בקרוב", phoneSub: "בקרוב" });
    const mixed = { meta: true, google: false, tiktok: true };
    expect(leadSourcesSentence(mixed)).toBe("טופס לאתר, קוד QR, כרטיס ביקור דיגיטלי, דף קביעת תור, טופסי לידים מפייסבוק ואינסטגרם, טופסי לידים מ-TikTok, ובקרוב Google.");
    expect(adSourceNode(mixed).sub).toBe("בקרוב: Google");
    const all = { meta: true, google: true, tiktok: true };
    expect(leadSourcesSentence(all)).not.toContain("בקרוב");
    expect(adSourceNode(all)).toEqual({ sub: "טופסי לידים", phoneSub: "" });
    expect(hebrewList(["א", "ב", "ג"])).toBe("א, ב וג");
  });

  it("the soon line shows only while a tag shows", () => {
    expect(pricingFootnote(true)).toContain(SOON_LINE);
    expect(pricingFootnote(false)).not.toContain(SOON_LINE);
    expect(HIGHLIGHTED_PLAN_KEY).toBe("pro");
  });
});
