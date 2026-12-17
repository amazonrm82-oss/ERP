// API-04: outgoing webhooks, the pieces apart from the database: the address rule (shared fixture with
// app.webhook_url_ok), the public-address rule judged on resolved addresses, the signature, one send's branches,
// the handler, and the mirrors of the migration's lists.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { webhookFacts } from "@/features/developers/openapi";
import { isPublicAddress, parseIpv4, parseIpv6 } from "@/features/webhooks/address";
import { createWebhookDeliverHandler, deliveryBody, parseDeliveryClaim } from "@/features/webhooks/deliver-handler";
import { AUTOMATION_STEP_EVENT, WEBHOOK_EVENTS, WEBHOOK_LOG_DAYS, WEBHOOK_MAX_TRIES, WEBHOOK_PENDING_MAX, WEBHOOK_RETRY_MINUTES, WEBHOOK_SOURCES } from "@/features/webhooks/model";
import { sendWebhookWith, type PostTarget } from "@/features/webhooks/send";
import { newWebhookSecret, signatureHeader, signatureValue, verifySignature } from "@/features/webhooks/signature";
import { normalizeWebhookUrl, webhookUrlOk } from "@/features/webhooks/url";
import type { ClaimedJob } from "@/features/jobs/registry";

const root = path.resolve(__dirname, "../..");
const fixture = JSON.parse(readFileSync(path.join(root, "tests/unit/fixtures/webhook-urls.json"), "utf8")) as { ok: string[]; bad: string[] };
const migrationName = readdirSync(path.join(root, "supabase/migrations")).find((name) => name.endsWith("_outgoing_webhooks.sql"));
const migration = readFileSync(path.join(root, "supabase/migrations", migrationName ?? "missing"), "utf8");

describe("API-04 webhook address rule", () => {
  it.each(fixture.ok)("accepts %s", (url) => expect(webhookUrlOk(url)).toBe(true));
  it.each(fixture.bad)("refuses %s", (url) => expect(webhookUrlOk(url)).toBe(false));
  it("normalizes what a person typed and explains a refusal in Hebrew", () => {
    expect(normalizeWebhookUrl("  https://Hooks.Example.co.il/in ")).toEqual({ ok: true, url: "https://hooks.example.co.il/in" });
    const refused = normalizeWebhookUrl("http://hooks.example.co.il");
    expect(refused.ok).toBe(false);
    expect(normalizeWebhookUrl("https://printer.local/x").ok).toBe(false);
  });
});

describe("API-04 public addresses", () => {
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "151.101.1.69",
    "2a00:1450:4001:80b::200e",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ])("public: %s", (address) => expect(isPublicAddress(address)).toBe(true));
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.5",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::127.0.0.1",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2002:a00:1::1",
    "2001::1",
    "fe80::1%eth0",
    "not an address",
    "",
  ])("refused: %s", (address) => expect(isPublicAddress(address)).toBe(false));
  it("parses addresses strictly", () => {
    expect(parseIpv4("1.2.3.4")).toEqual([1, 2, 3, 4]);
    expect(parseIpv4("01.2.3.4")).toBeNull();
    expect(parseIpv4("256.1.1.1")).toBeNull();
    expect(parseIpv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
    expect(parseIpv6("2001:db8::1")).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6("1::2::3")).toBeNull();
    expect(parseIpv6("1:2:3:4:5:6:7:8:9")).toBeNull();
  });
});

describe("API-04 signature", () => {
  it("signs the time and the exact body, and verifies within five minutes", () => {
    const secret = "whsec_test_secret";
    const body = '{"id":"x"}';
    const header = signatureHeader(secret, 1_700_000_000, body);
    expect(header).toBe(`t=1700000000,v1=${signatureValue(secret, 1_700_000_000, body)}`);
    expect(signatureValue(secret, 1_700_000_000, body)).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySignature(secret, header, body, 1_700_000_100)).toBe(true);
    expect(verifySignature(secret, header, `${body} `, 1_700_000_100)).toBe(false);
    expect(verifySignature("whsec_other", header, body, 1_700_000_100)).toBe(false);
    expect(verifySignature(secret, header, body, 1_700_000_000 + 301)).toBe(false);
    expect(verifySignature(secret, "garbage", body, 1_700_000_000)).toBe(false);
  });
  it("makes a fresh secret with a short hint the database accepts", () => {
    const a = newWebhookSecret();
    const b = newWebhookSecret();
    expect(a.plain).toMatch(/^whsec_[A-Za-z0-9_-]{40,}$/);
    expect(a.hint).toMatch(/^whsec_[A-Za-z0-9_-]{4}$/);
    expect(a.plain.startsWith(a.hint)).toBe(true);
    expect(a.plain).not.toBe(b.plain);
  });
});

describe("API-04 one send", () => {
  const input = { url: "https://hooks.example.co.il:8443/in?x=1", body: "{}", headers: { "X-Test": "1" } };
  function deps(addresses: string[] | Error, status: number | null, error?: "timeout" | "tls_failed" | "connect_failed") {
    const posted: PostTarget[] = [];
    return {
      posted,
      deps: {
        resolve: async () => {
          if (addresses instanceof Error) throw addresses;
          return addresses;
        },
        post: async (target: PostTarget) => {
          posted.push(target);
          return { status, error };
        },
      },
    };
  }

  it("posts to the vetted address with the host's name for TLS", async () => {
    const d = deps(["93.184.216.34"], 204);
    expect(await sendWebhookWith(input, d.deps)).toEqual({ ok: true, status: 204, code: null });
    expect(d.posted).toHaveLength(1);
    expect(d.posted[0]).toMatchObject({ address: "93.184.216.34", host: "hooks.example.co.il", hostHeader: "hooks.example.co.il:8443", port: 8443, path: "/in?x=1" });
  });
  it("refuses a host with any private address, before anything is posted", async () => {
    const d = deps(["93.184.216.34", "10.0.0.1"], 200);
    expect(await sendWebhookWith(input, d.deps)).toEqual({ ok: false, status: null, code: "address_refused" });
    expect(d.posted).toHaveLength(0);
  });
  it("never follows a redirect", async () => {
    expect((await sendWebhookWith(input, deps(["93.184.216.34"], 302).deps)).code).toBe("redirect");
  });
  it("names the failure", async () => {
    expect((await sendWebhookWith(input, deps(new Error("x"), 200).deps)).code).toBe("dns_failed");
    expect((await sendWebhookWith(input, deps([], 200).deps)).code).toBe("dns_failed");
    expect(await sendWebhookWith(input, deps(["93.184.216.34"], 500).deps)).toEqual({ ok: false, status: 500, code: "http_status" });
    expect((await sendWebhookWith(input, deps(["93.184.216.34"], null, "timeout").deps)).code).toBe("timeout");
    expect((await sendWebhookWith({ ...input, url: "https://localhost/x" }, deps(["93.184.216.34"], 200).deps)).code).toBe("url_invalid");
  });
});

describe("API-04 handler", () => {
  const job = { id: "11111111-1111-4111-8111-111111111111", lease: "22222222-2222-4222-8222-222222222222", kind: "webhook.deliver", organization_id: "33333333-3333-4333-8333-333333333333", payload: {}, attempt: 1 } as unknown as ClaimedJob;
  const send = {
    status: "send",
    delivery_id: "44444444-4444-4444-8444-444444444444",
    webhook_id: "55555555-5555-4555-8555-555555555555",
    organization_id: "33333333-3333-4333-8333-333333333333",
    url: "https://hooks.example.co.il/in",
    secret: "v1:cipher",
    event_type: "lead.created",
    record_type: "lead",
    record_id: "66666666-6666-4666-8666-666666666666",
    source: "user",
    api_key_id: null,
    occurred_at: "2026-12-07T10:00:00Z",
    attempt: 1,
  };

  it("sends a thin, signed body and records the outcome", async () => {
    const sent: { headers: Record<string, string>; body: string }[] = [];
    const recorded: unknown[] = [];
    const handler = createWebhookDeliverHandler({
      claim: async () => send,
      record: async (_job, outcome) => {
        recorded.push(outcome);
        return { status: "delivered" };
      },
      openSecret: () => "whsec_plain",
      send: async (input) => {
        sent.push(input);
        return { ok: true, status: 200, code: null };
      },
      nowSeconds: () => 1_700_000_000,
    });
    expect(await handler(job)).toEqual({ status: "ended", reason: "delivered" });
    expect(JSON.parse(sent[0].body)).toEqual({
      id: send.delivery_id,
      type: "lead.created",
      created_at: send.occurred_at,
      organization_id: send.organization_id,
      data: { object: "lead", id: send.record_id, source: "user" },
    });
    expect(verifySignature("whsec_plain", sent[0].headers["X-Mexuz-Signature"], sent[0].body, 1_700_000_000)).toBe(true);
    expect(sent[0].headers["X-Mexuz-Event"]).toBe("lead.created");
    expect(sent[0].headers["X-Mexuz-Delivery"]).toBe(send.delivery_id);
    expect(recorded).toEqual([{ ok: true, status: 200, code: null }]);
  });
  it("records an unreadable secret without sending", async () => {
    let sends = 0;
    const recorded: unknown[] = [];
    const handler = createWebhookDeliverHandler({
      claim: async () => send,
      record: async (_job, outcome) => {
        recorded.push(outcome);
        return { status: "retry" };
      },
      openSecret: () => {
        throw new Error("no key");
      },
      send: async () => {
        sends += 1;
        return { ok: true, status: 200, code: null };
      },
    });
    expect(await handler(job)).toEqual({ status: "ended", reason: "retry" });
    expect(sends).toBe(0);
    expect(recorded).toEqual([{ ok: false, status: null, code: "secret_unreadable" }]);
  });
  it("ends a cancelled delivery and fails on an unexpected answer", async () => {
    const base = { record: async () => ({ status: "delivered" }), openSecret: () => "x", send: async () => ({ ok: true, status: 200, code: null }) };
    expect(await createWebhookDeliverHandler({ ...base, claim: async () => ({ status: "cancelled" }) })(job)).toEqual({ status: "ended", reason: "cancelled" });
    // a destination with a try in flight or a retry waiting: the database handed the job back, nothing is sent
    let sends = 0;
    const busy = createWebhookDeliverHandler({ ...base, send: async () => ((sends += 1), { ok: true, status: 200, code: null }), claim: async () => ({ status: "busy" }) });
    expect(await busy(job)).toEqual({ status: "ended", reason: "busy" });
    expect(sends).toBe(0);
    expect((await createWebhookDeliverHandler({ ...base, claim: async () => ({ refused: "stale" }) })(job)).status).toBe("failed");
    expect((await createWebhookDeliverHandler({ ...base, claim: async () => ({ status: "send", url: 1 }) })(job)).status).toBe("failed");
  });
  it("puts no record field but ids in the body", () => {
    const claim = parseDeliveryClaim({ ...send, event_type: "webhook.test", record_type: null, record_id: null, source: null });
    expect(claim && "status" in claim && claim.status === "send" ? JSON.parse(deliveryBody(claim)).data : "x").toBeNull();
  });
  it("names the source, and the API key's id only for an API change (owner (650) א)", () => {
    const body = (over: Record<string, unknown>) => {
      const claim = parseDeliveryClaim({ ...send, ...over });
      return claim && "status" in claim && claim.status === "send" ? JSON.parse(deliveryBody(claim)).data : claim;
    };
    const key = "77777777-7777-4777-8777-777777777777";
    expect(body({ source: "automation" })).toEqual({ object: "lead", id: send.record_id, source: "automation" });
    expect(body({ source: "system" })).toEqual({ object: "lead", id: send.record_id, source: "system" });
    // a key whose row was removed: api without an id
    expect(body({ source: "api", api_key_id: null })).toEqual({ object: "lead", id: send.record_id, source: "api" });
    expect(body({ source: "api", api_key_id: key })).toEqual({ object: "lead", id: send.record_id, source: "api", api_key_id: key });
    expect(body({ event_type: "task.updated", record_type: "task" })).toEqual({ object: "task", id: send.record_id, source: "user" });
    expect(body({ event_type: "company.deleted", record_type: "company" })).toMatchObject({ object: "company" });
    // shapes the database never answers are refused
    expect(body({ source: "user", api_key_id: key })).toBeNull();
    expect(body({ source: "system", api_key_id: key })).toBeNull();
    expect(body({ source: "robot" })).toBeNull();
    expect(body({ source: null })).toBeNull();
    expect(body({ api_key_id: "not-a-uuid", source: "api" })).toBeNull();
    // the event is judged against the closed list, never a pattern (AUT-09 review)
    expect(body({ event_type: "lead.renamed" })).toBeNull();
    expect(body({ event_type: "automation.other" })).toBeNull();
    expect(body({ event_type: "webhook.other", record_type: null, record_id: null, source: null })).toBeNull();
  });
});

describe("AUT-09 the automation step's event (owner (779) א)", () => {
  const send = {
    status: "send",
    delivery_id: "44444444-4444-4444-8444-444444444444",
    webhook_id: "55555555-5555-4555-8555-555555555555",
    organization_id: "33333333-3333-4333-8333-333333333333",
    url: "https://hooks.example.co.il/in",
    secret: "v1:cipher",
    event_type: "lead.created",
    record_type: "lead",
    record_id: "66666666-6666-4666-8666-666666666666",
    source: "user",
    api_key_id: null,
    occurred_at: "2026-12-07T10:00:00Z",
    attempt: 1,
  };
  const rule = "88888888-8888-4888-8888-888888888888";
  const run = "99999999-9999-4999-8999-999999999999";
  const step = { ...send, event_type: AUTOMATION_STEP_EVENT, record_type: "deal", source: "automation", automation_id: rule, run_id: run };
  const parsed = (over: Record<string, unknown>) => {
    const claim = parseDeliveryClaim({ ...step, ...over });
    return claim && "status" in claim && claim.status === "send" ? claim : null;
  };
  it("sends ids only: the record, source automation, the rule and the run", () => {
    const claim = parsed({});
    expect(claim).not.toBeNull();
    expect(JSON.parse(deliveryBody(claim!))).toEqual({
      id: send.delivery_id,
      type: "automation.step",
      created_at: send.occurred_at,
      organization_id: send.organization_id,
      data: { object: "deal", id: send.record_id, source: "automation", automation_id: rule, run_id: run },
    });
  });
  it("refuses shapes the database never answers", () => {
    expect(parsed({ automation_id: null })).toBeNull();
    expect(parsed({ run_id: "nope" })).toBeNull();
    expect(parsed({ source: "user" })).toBeNull();
    expect(parsed({ record_type: "automation" })).toBeNull();
    // the rule and run ids belong to the step's event only
    expect(parseDeliveryClaim({ ...send, automation_id: rule, run_id: run })).toBeNull();
    expect(parsed({ event_type: "lead.created", record_type: "lead" })).toBeNull();
  });
  it("is the event the migration's delivery constraint adds, and never one a destination subscribes to", () => {
    const name = readdirSync(path.join(root, "supabase/migrations")).find((f) => f.endsWith("_automation_call_webhook.sql"));
    const sql = readFileSync(path.join(root, "supabase/migrations", name ?? "missing"), "utf8");
    expect(sql).toContain(`'webhook.test', '${AUTOMATION_STEP_EVENT}')) not valid`);
    expect(WEBHOOK_EVENTS as readonly string[]).not.toContain(AUTOMATION_STEP_EVENT);
  });
});

describe("API-04 ports (owner (655) ב)", () => {
  it("only 443 (written or not) and 8443", () => {
    expect(webhookUrlOk("https://hooks.example.co.il/in")).toBe(true);
    expect(webhookUrlOk("https://hooks.example.co.il:443/in")).toBe(true);
    expect(webhookUrlOk("https://hooks.example.co.il:8443/in")).toBe(true);
    for (const port of ["80", "8080", "444", "0443", "1024", "65535", "8444"]) expect(webhookUrlOk(`https://hooks.example.co.il:${port}/in`), port).toBe(false);
    const refused = normalizeWebhookUrl("https://hooks.example.co.il:9000/in");
    expect(refused).toEqual({ ok: false, message: "אפשר לשלוח רק לפורט 443 (ברירת המחדל) או 8443." });
  });
  it("the sender refuses any other port before resolving or posting", async () => {
    let resolved = 0;
    const posted: PostTarget[] = [];
    const deps = {
      resolve: async () => ((resolved += 1), ["93.184.216.34"]),
      post: async (target: PostTarget) => (posted.push(target), { status: 200 }),
    };
    expect(await sendWebhookWith({ url: "https://hooks.example.co.il:8080/in", body: "{}", headers: {} }, deps)).toEqual({ ok: false, status: null, code: "url_invalid" });
    expect(resolved).toBe(0);
    expect(posted).toHaveLength(0);
    expect((await sendWebhookWith({ url: "https://hooks.example.co.il/in", body: "{}", headers: {} }, deps)).ok).toBe(true);
    expect(posted[0].port).toBe(443);
  });
});

describe("API-04 mirrors of the migration", () => {
  it("lists the same events", () => {
    const sql = /create or replace function app\.webhook_event_types\(\)[\s\S]*?array\[([^\]]*)\]/.exec(migration)?.[1] ?? "";
    const events = [...sql.matchAll(/'([a-z.]+)'/g)].map((m) => m[1]);
    expect(events).toEqual([...WEBHOOK_EVENTS]);
    expect(WEBHOOK_EVENTS).toContain("task.deleted");
    expect(WEBHOOK_EVENTS).toContain("company.created");
  });
  it("documents the database's final-4xx rule (owner (656) ב: only 408 and 429 are retried)", () => {
    const codes = /p_http between 400 and 499 and p_http not in \(([0-9, ]+)\)/.exec(migration)?.[1];
    expect(codes).toBe("408, 429");
    expect(webhookFacts().finalRule).toContain("חוץ מ-408 ו-429");
    expect(webhookFacts().finalRule).not.toMatch(/401|403/);
  });
  it("names the same sources, cap and retention", () => {
    const sources = /create or replace function app\.webhook_sources\(\)[\s\S]*?array\[([^\]]*)\]/.exec(migration)?.[1] ?? "";
    expect([...sources.matchAll(/'([a-z]+)'/g)].map((m) => m[1])).toEqual([...WEBHOOK_SOURCES]);
    const cap = /create or replace function app\.webhook_pending_max\(\)[\s\S]*?else (\d+) end/.exec(migration)?.[1];
    expect(Number(cap)).toBe(WEBHOOK_PENDING_MAX);
    const purgeName = readdirSync(path.join(root, "supabase/migrations")).find((name) => name.endsWith("_webhook_deliveries_purge.sql"));
    const purge = readFileSync(path.join(root, "supabase/migrations", purgeName ?? "missing"), "utf8");
    expect(/d\.created_at < now\(\) - interval '(\d+) days'/.exec(purge)?.[1]).toBe(String(WEBHOOK_LOG_DAYS));
  });
  it("waits the same times between tries", () => {
    const body = /create or replace function app\.webhook_retry_delay[\s\S]*?\$\$;/.exec(migration)?.[0] ?? "";
    const minutes = [...body.matchAll(/interval '(\d+) (minutes|hours)'/g)].map((m) => Number(m[1]) * (m[2] === "hours" ? 60 : 1));
    expect(minutes).toEqual([...WEBHOOK_RETRY_MINUTES]);
    expect(WEBHOOK_MAX_TRIES).toBe(WEBHOOK_RETRY_MINUTES.length + 1);
  });
});
