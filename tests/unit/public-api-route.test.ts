import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// API-02 / API-03: the route handler with the database mocked: what is refused before the database, what reaches it
// (the key's SHA-256, never the token; the rate call first, then the action), and how the answers become the HTTP answer.
const rpc = vi.fn();
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({ rpc }) }));
vi.mock("@/lib/log-server", () => ({ serverLog: async () => undefined }));

const { handleApiRequest } = await import("@/features/public-api/server");
const { GET: listLeads, POST: createLead } = await import("@/app/api/v1/leads/route");
const { PATCH: patchContact } = await import("@/app/api/v1/contacts/[id]/route");

const TOKEN = `mxz_live_${"Ab_-".repeat(10)}xyz`;
const HASH = createHash("sha256").update(TOKEN, "utf8").digest("hex");
const ID = "0b0c8f66-1111-4222-8333-444455556666";
const req = (url: string, init: RequestInit & { token?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.token !== null) headers.set("authorization", `Bearer ${init.token ?? TOKEN}`);
  return new Request(`https://example.test${url}`, { ...init, headers });
};

let action: { data: unknown; error: unknown };
let rate: { data: unknown; error: unknown };

beforeEach(() => {
  rpc.mockReset();
  rate = { data: { ok: true, headers: { "X-RateLimit-Remaining": "59" } }, error: null };
  action = { data: { status: 200, body: { data: [], has_more: false, next_cursor: null }, headers: {} }, error: null };
  rpc.mockImplementation(async (fn: string) => (fn === "api_rate_take" ? rate : action));
});

const actionCalls = () => rpc.mock.calls.filter(([fn]) => fn !== "api_rate_take");

describe("public API route", () => {
  it("a missing or malformed key answers 401 before the database", async () => {
    for (const token of [null, "nope", `mxz_live_short`]) {
      const res = await listLeads(req("/api/v1/leads", { token }));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toBe("Bearer");
      expect(await res.json()).toEqual({ error: { code: "unauthorized", message: "A valid API key is required." } });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("the rate call comes first with the key's SHA-256; then the list with the parsed parameters; headers pass, never cached, no CORS", async () => {
    const res = await listLeads(req(`/api/v1/leads?limit=10&owner_id=${ID}&sort=updated_at`));
    expect(res.status).toBe(200);
    expect(rpc.mock.calls[0]).toEqual(["api_rate_take", { p_token_sha256: HASH, p_ip_hash: null }]);
    expect(rpc.mock.calls[1]).toEqual(["api_list", { p_token_sha256: HASH, p_object: "lead", p_params: { limit: 10, sort: "updated_at", filters: { owner_id: ID } } }]);
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(TOKEN);
    expect(res.headers.get("x-ratelimit-remaining")).toBe("59");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const bad = await listLeads(req("/api/v1/leads?limit=500"));
    expect([bad.status, (await bad.json()).error.code]).toEqual([400, "invalid_limit"]);
  });

  it("a refusal of the rate call is the answer: no action runs; a 429 goes through the shared helper", async () => {
    rate = { data: { ok: false, answer: { status: 429, body: { error: { code: "rate_limited", message: "Too many requests." } }, headers: { "Retry-After": "17", "X-RateLimit-Remaining": "0" } } }, error: null };
    const res = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect([res.status, res.headers.get("retry-after"), res.headers.get("x-ratelimit-remaining")]).toEqual([429, "17", "0"]);
    expect(actionCalls()).toEqual([]);
    rate = { data: { ok: false, answer: { status: 401, body: { error: { code: "unauthorized", message: "A valid API key is required." } }, headers: { "WWW-Authenticate": "Bearer" } } }, error: null };
    const unauthorized = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect(unauthorized.status).toBe(401);
    expect(actionCalls()).toEqual([]);
  });

  it("a create sends the body and the Idempotency-Key; a bad body or key is refused before the database", async () => {
    action = { data: { status: 201, body: { data: { id: ID }, result: "created" }, headers: {} }, error: null };
    const res = await createLead(req("/api/v1/leads", { method: "POST", body: '{"full_name":"דנה"}', headers: { "Idempotency-Key": "abc-1" } }));
    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("api_create", { p_token_sha256: HASH, p_object: "lead", p_body: { full_name: "דנה" }, p_idempotency_key: "abc-1" });
    rpc.mockClear();
    expect((await createLead(req("/api/v1/leads", { method: "POST", body: "{" }))).status).toBe(400);
    expect((await createLead(req("/api/v1/leads", { method: "POST", body: "{}", headers: { "Idempotency-Key": "a b" } }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("L4: a body over 64 KB is refused by its Content-Length before it is read, and a streamed one is cut", async () => {
    const declared = await createLead(req("/api/v1/leads", { method: "POST", body: "{}", headers: { "Content-Length": "70000" } }));
    expect([declared.status, (await declared.json()).error.code]).toEqual([413, "payload_too_large"]);
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const streamed = await createLead(req("/api/v1/leads", { method: "POST", body: stream, duplex: "half" } as RequestInit));
    expect(streamed.status).toBe(413);
    expect(pulled).toBeLessThan(10);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an id that is not a uuid is 404 before the database; PATCH reaches api_update", async () => {
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    expect((await patchContact(req("/api/v1/contacts/x", { method: "PATCH", body: "{}" }), ctx("x"))).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    await patchContact(req(`/api/v1/contacts/${ID}`, { method: "PATCH", body: '{"city":"חיפה"}' }), ctx(ID));
    expect(rpc).toHaveBeenCalledWith("api_update", { p_token_sha256: HASH, p_object: "contact", p_id: ID, p_body: { city: "חיפה" }, p_idempotency_key: null });
  });

  it("a database error is 500 with no detail; an action's 500 is logged by its code, never sent", async () => {
    action = { data: null, error: { code: "42501", message: "secret detail" } };
    const failed = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain("secret detail");
    action = { data: { status: 500, body: { error: { code: "internal", message: "Something went wrong." } }, headers: {}, log_code: "inner_changed" }, error: null };
    const inner = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect(inner.status).toBe(500);
    expect(JSON.stringify(await inner.json())).not.toContain("inner_changed");
  });

  it("a statement timeout (57014) answers 503 timeout with Retry-After, from the rate call or the action, never 500", async () => {
    action = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    const res = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect([res.status, res.headers.get("retry-after"), res.headers.get("x-ratelimit-remaining")]).toEqual([503, "5", "59"]);
    const body = await res.json();
    expect(body).toEqual({ error: { code: "timeout", message: "The request took too long. Try again." } });
    rpc.mockClear();
    rate = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
    const early = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect([early.status, early.headers.get("retry-after"), (await early.json()).error.code]).toEqual([503, "5", "timeout"]);
    expect(actionCalls()).toEqual([]);
  });
});
