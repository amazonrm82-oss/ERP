import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { ClaimedJob } from "@/features/jobs/registry";
import { exceedingQuotas, storageAddonGb, switchedOff } from "@/features/subscription-billing/downgrade";
import { createBillingHandler } from "@/features/subscription-billing/handler";
import { openMethodPage } from "@/features/subscription-billing/method";
import { createFakeBillingProvider, createFakePlatformInvoiceProvider, fakeBillingWebhookRequest } from "@/features/subscription-billing/providers/fake";
import { billingProviders } from "@/features/subscription-billing/providers/select";
import { billingPeriodEnd, billingPrice, prorate, vatOf } from "@/features/subscription-billing/rules";
import { billingWebhookRoute, type BillingWebhookDb } from "@/features/subscription-billing/webhook";

import fixture from "./fixtures/billing-rules.json";

// BIL-02..BIL-07 (owner (419) א): the pure rules (shared fixture with tests/db/396), the provider choice, the worker's handler
// and the signed webhook.

describe("billing rules (shared fixture with app.billing_*)", () => {
  it("prices a full period", () => {
    for (const row of fixture.price) expect(billingPrice(row.monthly, row.annual, row.unit, row.cycle, row.seats), JSON.stringify(row)).toBe(row.expect);
  });
  it("ends a period on the billing day, clamped to the month", () => {
    for (const row of fixture.period_end) expect(billingPeriodEnd(row.start, row.cycle, row.anchor), JSON.stringify(row)).toBe(row.expect);
  });
  it("prorates by whole days, half up", () => {
    for (const row of fixture.prorate) expect(prorate(row.full, row.total, row.left), JSON.stringify(row)).toBe(row.expect);
  });
  it("rounds VAT half up once", () => {
    for (const row of fixture.vat) expect(vatOf(row.net, row.rate), JSON.stringify(row)).toBe(row.expect);
  });
});

describe("BIL-06: what a downgrade leaves over the new plan", () => {
  it("lists quotas over the target's limits and capabilities it switches off", () => {
    const usage = [
      { key: "max_users", label: "משתמשים", used: 6, limit: 10 },
      { key: "max_records", label: "רשומות", used: 100, limit: null },
    ];
    expect(exceedingQuotas(usage, { max_users: 3 })).toEqual([{ key: "max_users", label: "משתמשים", used: 6, limit: 3, unit: undefined }]);
    expect(exceedingQuotas(usage, {})).toEqual([]);
    expect(exceedingQuotas(usage, null)).toEqual([]);
    expect(switchedOff({}, {})).toEqual([]);
  });

  it("RVW-236: the storage add-on in force is added to the target plan's storage cap (never to an uncapped plan)", () => {
    const usage = [{ key: "storage_gb", label: "אחסון קבצים", used: 12, limit: 60, unit: "GB" }];
    // 12 GB used, a 50 GB add-on, a plan of 5 GB: the cap is 55 GB, nothing is over it
    expect(exceedingQuotas(usage, { storage_gb: 5 }, { storage_gb: 50 })).toEqual([]);
    // without the add-on the same plan is over
    expect(exceedingQuotas(usage, { storage_gb: 5 })).toEqual([{ key: "storage_gb", label: "אחסון קבצים", used: 12, limit: 5, unit: "GB" }]);
    expect(exceedingQuotas(usage, { storage_gb: 5 }, { storage_gb: 5 })).toEqual([{ key: "storage_gb", label: "אחסון קבצים", used: 12, limit: 10, unit: "GB" }]);
    // an uncapped plan stays uncapped
    expect(exceedingQuotas(usage, {}, { storage_gb: 50 })).toEqual([]);
    expect(storageAddonGb({ allowed: true, storage_addon: { gb: 50 } })).toBe(50);
    expect(storageAddonGb({ allowed: true, storage_addon: { gb: null, next_gb: 10 } })).toBe(0);
    expect(storageAddonGb({ allowed: true, storage_addon: null })).toBe(0);
    expect(storageAddonGb({ allowed: false })).toBe(0);
    expect(storageAddonGb(null)).toBe(0);
  });
});

describe("billing providers (fake only, never on Vercel production or preview)", () => {
  it("is chosen only by BILLING_PROVIDER=fake off Vercel or on development", () => {
    expect(billingProviders({})).toBeNull();
    expect(billingProviders({ BILLING_PROVIDER: "grow" })).toBeNull();
    expect(billingProviders({ BILLING_PROVIDER: "fake" })?.billing.code).toBe("fake");
    expect(billingProviders({ BILLING_PROVIDER: "fake", VERCEL_ENV: "development" })?.billing.code).toBe("fake");
    expect(billingProviders({ BILLING_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(billingProviders({ BILLING_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
  });

  it("charges a request id once and declines on demand", async () => {
    const p = createFakeBillingProvider();
    const charge = { idempotencyKey: "r1", token: "fake_tok_x", amountAgorot: 100, currency: "ILS" as const, description: "x" };
    const a = await p.chargeToken(charge);
    const b = await p.chargeToken(charge);
    expect(a).toEqual(b);
    expect(p.charges()).toHaveLength(1);
    p.declineNext("card_declined");
    expect(await p.chargeToken({ ...charge, idempotencyKey: "r2" })).toEqual({ ok: false, code: "card_declined", final: true });
    expect(await p.chargeToken({ ...charge, idempotencyKey: "r3", token: "other" })).toEqual({ ok: false, code: "token_unknown", final: true });
  });
});

describe("BIL-03: card details never pass through our code", () => {
  const dir = path.join(process.cwd(), "src/features/subscription-billing");
  const files = (d: string): string[] =>
    readdirSync(d).flatMap((f) => {
      const full = path.join(d, f);
      return statSync(full).isDirectory() ? files(full) : [full];
    });
  it("has no card-number or security-code field", () => {
    const banned = /\b(card_?number|cardNumber|pan|cvv|cvc|cvv2|security_?code|securityCode)\b/i;
    for (const file of files(dir)) expect(banned.test(readFileSync(file, "utf8")), file).toBe(false);
  });
});

const job: ClaimedJob = { id: "11111111-1111-4111-8111-111111111111", lease: "22222222-2222-4222-8222-222222222222", kind: "billing.charge", organizationId: "33333333-3333-4333-8333-333333333333", payload: {}, attempt: 1 } as unknown as ClaimedJob;
const crypto = { encrypt: (plain: string, ref: string) => `enc(${plain}|${ref})`, decrypt: (env: string) => env.replace(/^enc\(([^|]*)\|.*\)$/, "$1") };

function handlerWith(claim: unknown, recordAnswers: unknown[] = [{ status: "paid" }]) {
  const records: Record<string, unknown>[] = [];
  const provider = createFakeBillingProvider();
  const invoices = createFakePlatformInvoiceProvider();
  const handler = createBillingHandler({
    provider,
    invoices,
    crypto,
    calls: {
      claim: async () => claim,
      record: async (_job, result) => {
        records.push(result);
        return recordAnswers.shift() ?? { status: "done" };
      },
    },
  });
  return { handler, records, provider, invoices };
}

describe("billing.charge handler", () => {
  it("charge: the request id is the idempotency key; a paid charge goes on to its invoice", async () => {
    const invoice = {
      mode: "invoice", request_id: "req2", invoice_id: "inv1", number: 7, issued_on: "2026-11-23", business_name: "עסק", business_tax_id: null,
      description: "מנוי", net_agorot: 100, vat_rate_bp: 1800, vat_agorot: 18, total_agorot: 118, currency: "ILS", to: "owner@example.com",
    };
    const s = handlerWith(
      { mode: "charge", request_id: "req2", provider: "fake", token_ciphertext: "enc(fake_tok_req1|req1)", token_ref: "req1", amount_agorot: 118, currency: "ILS", description: "מנוי" },
      [{ status: "invoice", invoice }, { status: "issued" }],
    );
    expect(await s.handler(job)).toEqual({ status: "done" });
    expect(s.provider.charges()).toEqual([{ idempotencyKey: "req2", amountAgorot: 118 }]);
    expect(s.records[0]).toEqual({ mode: "charge", ok: true, provider_payment_id: "fake_charge_1" });
    expect(s.records[1]).toEqual({ mode: "invoice", ok: true, provider_document_id: "fake_invoice_7", emailed: true });
    expect(s.invoices.emails()).toEqual([{ documentId: "fake_invoice_7", to: "owner@example.com" }]);
  });

  it("charge: a declined charge is recorded as a final failure; an unreadable token never reaches the provider", async () => {
    const claim = { mode: "charge", request_id: "req3", provider: "fake", token_ciphertext: "enc(fake_tok_req1|req1)", token_ref: "req1", amount_agorot: 118, currency: "ILS", description: "x" };
    const s = handlerWith(claim, [{ status: "failed" }]);
    s.provider.declineNext("card_declined");
    expect(await s.handler(job)).toEqual({ status: "done" });
    expect(s.records).toEqual([{ mode: "charge", ok: false, code: "card_declined", final: true }]);

    const broken = createBillingHandler({
      provider: s.provider,
      invoices: s.invoices,
      crypto: { ...crypto, decrypt: () => { throw new Error("no key"); } },
      calls: { claim: async () => claim, record: async (_j, r) => { s.records.push(r); return { status: "failed" }; } },
    });
    s.provider.declineNext(null);
    await broken(job);
    expect(s.records.at(-1)).toEqual({ mode: "charge", ok: false, code: "token_unreadable", final: true });
    expect(s.provider.charges()).toEqual([]);
  });

  it("a pending answer goes back to the queue; stale and finished end the try", async () => {
    const claim = { mode: "charge", request_id: "req4", provider: "fake", token_ciphertext: "enc(fake_tok_req1|req1)", token_ref: "req1", amount_agorot: 1, currency: "ILS", description: "x" };
    expect((await handlerWith(claim, [{ status: "pending" }]).handler(job)).status).toBe("failed");
    expect(await handlerWith({ refused: "stale" }).handler(job)).toEqual({ status: "failed", error: "stale lease" });
    expect(await handlerWith({ refused: "finished" }).handler(job)).toEqual({ status: "done" });
    const refused = await handlerWith({ refused: "billing:no_method" }).handler(job);
    expect(refused).toMatchObject({ status: "failed", final: true });
  });
});

const signedEvent = { event_id: "ev_1", type: "token.saved", request_id: "44444444-4444-4444-8444-444444444444", token: "fake_tok_abc", last4: "1234", exp_month: 5, exp_year: 2031 };
const post = (body: string, headers: Headers) => new Request("https://x.example/api/billing/fake/webhook", { method: "POST", body, headers });

function webhookSetup(answer: unknown = { status: "recorded" }) {
  const calls: { provider: string; event: Record<string, unknown> }[] = [];
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  let dbMade = 0;
  const db: BillingWebhookDb = { record: async (provider, event) => { calls.push({ provider, event }); return answer; } };
  return {
    deps: {
      provider: () => createFakeBillingProvider(),
      db: () => { dbMade += 1; return db; },
      encrypt: crypto.encrypt,
      log: (event: string, fields: Record<string, unknown>) => logs.push({ event, fields }),
    },
    calls,
    logs,
    made: () => dbMade,
  };
}

describe("billing provider webhook (BIL-03)", () => {
  it("a validly signed token.saved reaches the database with the token encrypted", async () => {
    const s = webhookSetup();
    const signed = fakeBillingWebhookRequest(signedEvent);
    const res = await billingWebhookRoute(post(signed.body, signed.headers), "fake", s.deps);
    expect(res.status).toBe(200);
    expect(s.calls).toEqual([
      {
        provider: "fake",
        event: {
          event_id: "ev_1", type: "token.saved", request_id: signedEvent.request_id, provider_payment_id: null, amount_agorot: null, currency: null,
          token: { ciphertext: `enc(fake_tok_abc|${signedEvent.request_id})`, last4: "1234", exp_month: 5, exp_year: 2031 },
        },
      },
    ]);
    expect(JSON.stringify(s.logs)).not.toContain("fake_tok_abc");
  });

  it("a bad or missing signature is refused (401) before the database", async () => {
    const s = webhookSetup();
    const signed = fakeBillingWebhookRequest(signedEvent, "another-secret");
    expect((await billingWebhookRoute(post(signed.body, signed.headers), "fake", s.deps)).status).toBe(401);
    const good = fakeBillingWebhookRequest(signedEvent);
    expect((await billingWebhookRoute(post(good.body.replace("1234", "9999"), good.headers), "fake", s.deps)).status).toBe(401);
    expect((await billingWebhookRoute(post(good.body, new Headers()), "fake", s.deps)).status).toBe(401);
    expect(s.made()).toBe(0);
    expect(JSON.stringify(s.logs)).not.toContain("1234");
  });

  it("another provider is not found, a body over 64 KB is 413, busy is 503 and invalid 400", async () => {
    const signed = fakeBillingWebhookRequest(signedEvent);
    expect((await billingWebhookRoute(post(signed.body, signed.headers), "grow", webhookSetup().deps)).status).toBe(404);
    const big = fakeBillingWebhookRequest({ ...signedEvent, pad: "x".repeat(70 * 1024) });
    const s = webhookSetup();
    expect((await billingWebhookRoute(post(big.body, big.headers), "fake", s.deps)).status).toBe(413);
    expect(s.made()).toBe(0);
    const busy = await billingWebhookRoute(post(signed.body, signed.headers), "fake", webhookSetup({ status: "busy" }).deps);
    expect(busy.status).toBe(503);
    expect(busy.headers.get("Retry-After")).toBe("60");
    expect((await billingWebhookRoute(post(signed.body, signed.headers), "fake", webhookSetup({ status: "invalid" }).deps)).status).toBe(400);
    expect((await billingWebhookRoute(post(signed.body, signed.headers), "fake", webhookSetup({ status: "duplicate" }).deps)).status).toBe(200);
  });
});

describe("BIL-03 (owner (461) ב): the payment-method page by a direct server call", () => {
  it("opens the request, asks the provider with the request id, and records the token as ciphertext only", async () => {
    const recorded: { id: string; result: Record<string, unknown> }[] = [];
    const status = await openMethodPage({
      provider: createFakeBillingProvider(),
      organizationId: "org",
      encrypt: crypto.encrypt,
      bind: (id, t) => `bind(${id}|${t.ciphertext})`,
      calls: {
        begin: async () => ({ status: "pending", requestId: "req1" }),
        record: async (id, result) => {
          recorded.push({ id, result });
          return "saved";
        },
      },
    });
    expect(status).toBe("saved");
    expect(recorded).toEqual([
      { id: "req1", result: { ok: true, provider_page_id: "fake_page_req1", token: { ciphertext: "enc(fake_tok_req1|req1)", last4: "4242", exp_month: 12, exp_year: 2030, binding: "bind(req1|enc(fake_tok_req1|req1))" } } },
    ]);
    expect(JSON.stringify(recorded)).not.toContain('"fake_tok_req1"');
  });

  it("a request that is not pending is answered as it stands; no key = a recorded failure, nothing plain", async () => {
    let asked = 0;
    const provider = { ...createFakeBillingProvider(), createMethodPage: async () => { asked += 1; throw new Error("x"); } };
    expect(await openMethodPage({ provider, organizationId: "o", encrypt: crypto.encrypt, bind: () => "b".repeat(64), calls: { begin: async () => ({ status: "saved", requestId: "r" }), record: async () => "x" } })).toBe("saved");
    expect(asked).toBe(0);
    const results: Record<string, unknown>[] = [];
    await openMethodPage({
      provider: createFakeBillingProvider(),
      organizationId: "o",
      encrypt: () => { throw new Error("no key"); },
      bind: () => "b".repeat(64),
      calls: { begin: async () => ({ status: "pending", requestId: "r2" }), record: async (_id, r) => { results.push(r); return "failed"; } },
    });
    expect(results).toEqual([{ ok: false, code: "no_secret_key" }]);
    await openMethodPage({ provider, organizationId: "o", encrypt: crypto.encrypt, bind: () => "b".repeat(64), calls: { begin: async () => ({ status: "pending", requestId: "r3" }), record: async (_id, r) => { results.push(r); return "failed"; } } });
    expect(results.at(-1)).toEqual({ ok: false, code: "unreachable" });
  });
});

describe("BIL-03 review 7: the payment page only on the provider's declared hosts", () => {
  it("accepts an https page on a declared host only", async () => {
    const { pageOnHosts } = await import("@/features/subscription-billing/method");
    const hosts = createFakeBillingProvider().pageHosts;
    expect(pageOnHosts("https://pay.fake-billing.invalid/p/1", hosts)).toBe(true);
    expect(pageOnHosts("http://pay.fake-billing.invalid/p/1", hosts)).toBe(false);
    expect(pageOnHosts("https://evil.example/p", hosts)).toBe(false);
    expect(pageOnHosts("https://pay.fake-billing.invalid.evil.example/p", hosts)).toBe(false);
    expect(pageOnHosts(null, hosts)).toBe(false);
    const results: Record<string, unknown>[] = [];
    const provider = { ...createFakeBillingProvider(), createMethodPage: async () => ({ providerPageId: "p", hostedUrl: "https://evil.example/pay", saved: null }) };
    await openMethodPage({ provider, organizationId: "o", encrypt: crypto.encrypt, bind: () => "b".repeat(64), calls: { begin: async () => ({ status: "pending", requestId: "r" }), record: async (_id, r) => { results.push(r); return "failed"; } } });
    expect(results).toEqual([{ ok: false, code: "page_host" }]);
  });
});

describe("BIL-03 delta review NEW-1: a saved token is bound by our server, and only a missing key is ours", () => {
  it("records nothing bound without the server secret", async () => {
    const results: Record<string, unknown>[] = [];
    await openMethodPage({
      provider: createFakeBillingProvider(),
      organizationId: "o",
      encrypt: crypto.encrypt,
      bind: () => null,
      calls: { begin: async () => ({ status: "pending", requestId: "r" }), record: async (_id, r) => { results.push(r); return "failed"; } },
    });
    expect(results).toEqual([{ ok: false, code: "no_binding_secret" }]);
  });

  it("the binding uses its own secret, never PUSH_DISPATCH_SECRET (owner (464) ב)", async () => {
    const { createHmac } = await import("node:crypto");
    const { bindBillingToken } = await import("@/features/subscription-billing/binding-server");
    const prior = { sign: process.env.BILLING_METHOD_SIGNING_SECRET, push: process.env.PUSH_DISPATCH_SECRET };
    const secret = "s".repeat(32);
    try {
      const t = { ciphertext: "c", last4: "4242", exp_month: 5, exp_year: 2031 };
      process.env.BILLING_METHOD_SIGNING_SECRET = `  ${secret}\n`;
      expect(bindBillingToken("r1", t)).toBe(createHmac("sha256", secret).update("mexuz-billing-token|r1|c|4242|5|2031").digest("hex"));
      // a space the database does not trim (no-break space) is kept, as btrim keeps it
      process.env.BILLING_METHOD_SIGNING_SECRET = `\u00a0${secret}`;
      expect(bindBillingToken("r1", t)).toBe(createHmac("sha256", `\u00a0${secret}`).update("mexuz-billing-token|r1|c|4242|5|2031").digest("hex"));
      process.env.BILLING_METHOD_SIGNING_SECRET = secret.slice(0, 31);
      expect(bindBillingToken("r1", t)).toBeNull();
      delete process.env.BILLING_METHOD_SIGNING_SECRET;
      process.env.PUSH_DISPATCH_SECRET = secret;
      expect(bindBillingToken("r1", t)).toBeNull();
    } finally {
      for (const [k, v] of [["BILLING_METHOD_SIGNING_SECRET", prior.sign], ["PUSH_DISPATCH_SECRET", prior.push]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("the binding text equals the database's", async () => {
    const { tokenBindingText } = await import("@/features/subscription-billing/method");
    expect(tokenBindingText("r1", { ciphertext: "c", last4: "4242", exp_month: 5, exp_year: 2031 })).toBe("mexuz-billing-token|r1|c|4242|5|2031");
  });

  it("a key version we lack is ours; a token that does not open is the customer's", async () => {
    const { decryptFailureCode } = await import("@/features/subscription-billing/handler");
    const { SecretError } = await import("@/features/integrations/crypto");
    expect(decryptFailureCode(new SecretError("unknown_version"))).toBe("secret_key_missing");
    expect(decryptFailureCode(new SecretError("no_key"))).toBe("secret_key_missing");
    expect(decryptFailureCode(new SecretError("decrypt_failed"))).toBe("token_unreadable");
    expect(decryptFailureCode(new SecretError("bad_envelope"))).toBe("token_unreadable");
    expect(decryptFailureCode(new Error("x"))).toBe("token_unreadable");
  });
});
