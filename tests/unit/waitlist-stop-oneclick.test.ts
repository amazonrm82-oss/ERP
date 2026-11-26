import { beforeEach, describe, expect, it, vi } from "vitest";

// RVW-143: the hourly cleanup removes a waitlist row soon after its one email went out. A mail program's one-click
// unsubscribe (RFC 8058) of such a token must answer like a removal (2xx) and must not count as a miss of OPS-02's shared
// limit; the same answer for every well-formed token, so nothing leaks. The page's own button keeps its 404.

let reply: { data: unknown; error: unknown } = { data: { status: "not_found" }, error: null };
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

const TOKEN = "a".repeat(32) + "B".repeat(16) + "_-".repeat(8);
const oneClick = async (token = TOKEN) => {
  const { handleWaitlistStop } = await import("@/features/landing/waitlist-stop-server");
  return handleWaitlistStop(
    new Request(`https://example.test/api/forms/waitlist-stop/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    }),
    token,
  );
};
const button = async () => {
  const { handleWaitlistStop } = await import("@/features/landing/waitlist-stop-server");
  return handleWaitlistStop(
    new Request(`https://example.test/api/forms/waitlist-stop/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
    TOKEN,
  );
};

describe("the waitlist one-click unsubscribe of a row the cleanup removed (RVW-143)", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("answers 200 like a removal and is not a miss", async () => {
    const { isMarkedNotFound } = await import("@/lib/public-not-found");
    const { WAITLIST_STOP_TEXTS } = await import("@/features/landing/waitlist-email");
    reply = { data: { status: "not_found" }, error: null };
    const gone = await oneClick();
    expect(gone.status).toBe(200);
    expect(await gone.text()).toBe(WAITLIST_STOP_TEXTS.removed);
    expect(isMarkedNotFound(gone)).toBe(false);
    expect(calls).toEqual(["landing_waitlist_stop"]);

    // the same answer as a real removal
    reply = { data: { status: "removed", plan: "עסקי" }, error: null };
    const removed = await oneClick();
    expect(removed.status).toBe(200);
    expect(await removed.text()).toBe(WAITLIST_STOP_TEXTS.removed);
    expect(isMarkedNotFound(removed)).toBe(false);
  });

  it("a malformed token is still not found (and counted); the page's button keeps its 404", async () => {
    const { isMarkedNotFound } = await import("@/lib/public-not-found");
    reply = { data: { status: "not_found" }, error: null };
    const bad = await oneClick("short");
    expect(bad.status).toBe(404);
    expect(isMarkedNotFound(bad)).toBe(true);
    expect(calls).toEqual([]);
    const page = await button();
    expect(page.status).toBe(404);
    expect(isMarkedNotFound(page)).toBe(true);
  });

  it("a rate limit keeps its answer", async () => {
    reply = { data: { rate_limited: true }, error: null };
    expect((await oneClick()).status).toBe(429);
  });
});
