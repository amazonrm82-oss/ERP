import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createStatusReader, STATUS_FAIL_SECONDS, STATUS_OK_SECONDS, statusView, type SystemStatus } from "@/features/health/status";
import { isPublicPath } from "@/lib/supabase/proxy";

// WEB-06 (owner's answer (499) א): the public status page shows OPS-05's check; a failure is held briefly, never cached long.

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");

describe("WEB-06 status reader", () => {
  it("answers a good check as it came", async () => {
    let calls = 0;
    const reader = createStatusReader(async () => {
      calls += 1;
      return { ok: true, checkedAt: "2026-11-24T10:00:00.000Z" };
    });
    expect(await reader()).toEqual({ ok: true, checkedAt: "2026-11-24T10:00:00.000Z" });
    await reader();
    expect(calls).toBe(2); // the good answer's caching is unstable_cache's, not this reader's
  });

  it("a throw, ok:false or a bad shape is a fault, timed now, and held for the fail window only", async () => {
    let now = Date.parse("2026-11-24T10:00:00.000Z");
    let calls = 0;
    let answer: () => Promise<SystemStatus> = async () => {
      throw new Error("down");
    };
    const reader = createStatusReader(
      () => {
        calls += 1;
        return answer();
      },
      () => now,
    );
    expect(await reader()).toEqual({ ok: false, checkedAt: "2026-11-24T10:00:00.000Z" });
    now += (STATUS_FAIL_SECONDS - 1) * 1000;
    expect((await reader()).checkedAt).toBe("2026-11-24T10:00:00.000Z");
    expect(calls).toBe(1);

    now += 1000;
    answer = async () => ({ ok: true, checkedAt: "2026-11-24T10:00:15.000Z" });
    expect(await reader()).toEqual({ ok: true, checkedAt: "2026-11-24T10:00:15.000Z" });
    expect(calls).toBe(2);

    for (const bad of [{ ok: false, checkedAt: "2026-11-24T10:00:15.000Z" }, { ok: true, checkedAt: "nope" }, null]) {
      now += STATUS_FAIL_SECONDS * 1000;
      answer = async () => bad as unknown as SystemStatus;
      expect((await reader()).ok).toBe(false);
    }
  });

  it("the cache keeps a good answer a minute, longer than a fault is held", () => {
    expect(STATUS_OK_SECONDS).toBe(60);
    expect(STATUS_FAIL_SECONDS).toBeLessThan(STATUS_OK_SECONDS);
    const server = read("src/features/health/status-server.ts");
    expect(server).toMatch(/unstable_cache\([\s\S]*revalidate: STATUS_OK_SECONDS/);
    expect(server).toMatch(/throw new Error/);
    expect(server).not.toMatch(/supabase\/service|SERVICE_ROLE|\.from\(|\.rpc\(/);
  });
});

describe("WEB-06 status view", () => {
  it("says up or down in words, with the check time in Israel time", () => {
    const up = statusView({ ok: true, checkedAt: "2026-11-24T10:05:00.000Z" });
    expect(up.tone).toBe("ok");
    expect(up.title).toBe("המערכת פועלת");
    expect(up.checkedAt).toContain("12:05");
    expect(up.checkedAtIso).toBe("2026-11-24T10:05:00.000Z");
    const down = statusView({ ok: false, checkedAt: "2026-07-01T21:30:00.000Z" });
    expect(down.tone).toBe("down");
    expect(down.title).toBe("יש תקלה כרגע");
    expect(down.checkedAt).toBe("2 ביולי 2026, 0:30"); // summer time: UTC+3, the next day
  });

  it("is public, listed for search engines and linked from the landing footer", () => {
    expect(isPublicPath("/status")).toBe(true);
    expect(isPublicPath("/status/x")).toBe(false);
    expect(read("src/app/robots.ts")).toContain('"/status$"');
    expect(read("src/app/sitemap.ts")).toContain("paths.status");
    // issue 31 (1.4): the footer's "מוצר" column, from site-nav.ts
    expect(read("src/features/landing/site-nav.ts")).toContain('{ href: paths.status, label: "מצב המערכת" }');
    expect(read("src/features/landing/components/sections.tsx")).toContain("FOOTER_PRODUCT.map");
  });
});
