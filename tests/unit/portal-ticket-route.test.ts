import { beforeEach, describe, expect, it, vi } from "vitest";

// RVW-276 (b), (c): the portal ticket route. The body is read as a stream and refused past 16 KB of BYTES (also without a
// content-length header, and Hebrew counted in bytes); every 429, the handler's and OPS-02's shared guard's, carries the
// form's own shape (reason and message) and no-referrer.

let reply: { data: unknown; error: unknown } = { data: { status: "received" }, error: null };
const calls: string[] = [];
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    rpc: async (name: string) => {
      calls.push(name);
      return reply;
    },
  }),
}));
vi.mock("@/lib/log-server", () => ({ serverLog: async () => undefined }));

const TOKEN = "a".repeat(64);

function streamed(text: string): Request {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += 1024) controller.enqueue(bytes.slice(at, at + 1024));
      controller.close();
    },
  });
  // no content-length header: a stream body
  return new Request(`https://example.test/api/forms/portal/${TOKEN}/ticket`, { method: "POST", body, duplex: "half" } as RequestInit);
}

const submit = async (request: Request) => {
  const { handlePortalTicketSubmit } = await import("@/features/customer-portal/public-server");
  return handlePortalTicketSubmit(request, TOKEN);
};

describe("portal ticket route (TKT-02, RVW-276)", () => {
  beforeEach(() => {
    calls.length = 0;
    reply = { data: { status: "received" }, error: null };
  });

  it("a ticket within 16 KB goes to the database", async () => {
    const res = await submit(streamed(JSON.stringify({ subject: "נושא", body: "תוכן" })));
    expect(res.status).toBe(200);
    expect(calls).toEqual(["portal_ticket_submit"]);
  });

  it("a body over 16 KB of bytes is refused without a content-length and before the database", async () => {
    // about 9,000 Hebrew letters: under 16,384 UTF-16 units, over 16 KB in UTF-8
    const res = await submit(streamed(JSON.stringify({ subject: "נושא", body: "א".repeat(9000) })));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, reason: "too_large" });
    expect(calls).toEqual([]);
  });

  it("the handler's 429 has the form's shape and no-referrer", async () => {
    reply = { data: { rate_limited: true }, error: null };
    const res = await submit(streamed(JSON.stringify({ subject: "נושא", body: "תוכן" })));
    expect(res.status).toBe(429);
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Retry-After")).toBeTruthy();
    const json = (await res.json()) as { reason?: string; message?: string };
    expect(json.reason).toBe("rate_limited");
    expect(json.message).toBeTruthy();
  });

  it("the route hands the same body to OPS-02's shared guard", async () => {
    const seen: { body?: object; headers?: Record<string, string> }[] = [];
    vi.doMock("@/lib/public-sender-server", () => ({
      guardPublicRoute: async (_r: Request, _k: string, _h: () => Promise<Response>, options: { body?: object; headers?: Record<string, string> }) => {
        seen.push(options);
        return new Response(null, { status: 204 });
      },
    }));
    vi.resetModules();
    const { POST } = await import("@/app/api/forms/portal/[token]/ticket/route");
    const { PORTAL_TICKET_RATE_LIMITED } = await import("@/features/customer-portal/public-server");
    await POST(new Request(`https://example.test/api/forms/portal/${TOKEN}/ticket`, { method: "POST", body: "{}" }), { params: Promise.resolve({ token: TOKEN }) });
    expect(seen).toHaveLength(1);
    expect(seen[0].body).toEqual(PORTAL_TICKET_RATE_LIMITED);
    expect(seen[0].body).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(seen[0].headers).toEqual({ "Referrer-Policy": "no-referrer" });
    vi.doUnmock("@/lib/public-sender-server");
  });
});
