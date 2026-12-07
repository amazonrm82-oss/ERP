import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// API-02 / API-03: the route handler with the database mocked: what is refused before the database, what reaches it
// (the key's SHA-256, never the token), and how the database's answer becomes the HTTP answer.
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

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: { status: 200, body: { data: [], has_more: false, next_cursor: null }, headers: { "X-RateLimit-Remaining": "59" } }, error: null });
});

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

  it("a list sends the key's SHA-256 and the parsed parameters; headers pass, never cached, no CORS", async () => {
    const res = await listLeads(req(`/api/v1/leads?limit=10&owner_id=${ID}&sort=updated_at`));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("api_list", { p_token_sha256: HASH, p_object: "lead", p_params: { limit: 10, sort: "updated_at", filters: { owner_id: ID } } });
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(TOKEN);
    expect(res.headers.get("x-ratelimit-remaining")).toBe("59");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    const bad = await listLeads(req("/api/v1/leads?limit=500"));
    expect([bad.status, (await bad.json()).error.code]).toEqual([400, "invalid_limit"]);
  });

  it("a create sends the body and the Idempotency-Key; a bad body or key is refused before the database", async () => {
    rpc.mockResolvedValueOnce({ data: { status: 201, body: { data: { id: ID }, result: "created" }, headers: {} }, error: null });
    const res = await createLead(req("/api/v1/leads", { method: "POST", body: '{"full_name":"דנה"}', headers: { "Idempotency-Key": "abc-1" } }));
    expect(res.status).toBe(201);
    expect(rpc).toHaveBeenCalledWith("api_create", { p_token_sha256: HASH, p_object: "lead", p_body: { full_name: "דנה" }, p_idempotency_key: "abc-1" });
    rpc.mockClear();
    expect((await createLead(req("/api/v1/leads", { method: "POST", body: "{" }))).status).toBe(400);
    expect((await createLead(req("/api/v1/leads", { method: "POST", body: "{}", headers: { "Idempotency-Key": "a b" } }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("an id that is not a uuid is 404 before the database; PATCH reaches api_update", async () => {
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    expect((await patchContact(req("/api/v1/contacts/x", { method: "PATCH", body: "{}" }), ctx("x"))).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    await patchContact(req(`/api/v1/contacts/${ID}`, { method: "PATCH", body: '{"city":"חיפה"}' }), ctx(ID));
    expect(rpc).toHaveBeenCalledWith("api_update", { p_token_sha256: HASH, p_object: "contact", p_id: ID, p_body: { city: "חיפה" }, p_idempotency_key: null });
  });

  it("the database's 429 goes out through the shared helper with its Retry-After; an error is 500 with no detail", async () => {
    rpc.mockResolvedValueOnce({
      data: { status: 429, body: { error: { code: "rate_limited", message: "Too many requests." } }, headers: { "Retry-After": "17", "X-RateLimit-Remaining": "0" } },
      error: null,
    });
    const res = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect([res.status, res.headers.get("retry-after"), res.headers.get("x-ratelimit-remaining")]).toEqual([429, "17", "0"]);
    rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "secret detail" } });
    const failed = await handleApiRequest(req("/api/v1/leads"), "lead", "list");
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain("secret detail");
  });
});
