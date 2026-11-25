import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CAP-12 (owner (509) א, 25 November 2026): Cloudflare Turnstile on the four public forms only during a flood. The database
// decides (public.public_form_captcha_needed, tests/db/400); these tests pin the server's decision around it, the four routes'
// order (the check before intake_submit), the pages' policy, and that the secret stays in one file.

const SECRET = "0x4AAAAAAAsecretsecretsecretsecretsecret";
const SITE = "0x4AAAAAAAsitekeysitekey";
const TOKEN = "0.tokenTOKENtoken-_abc.def";
const FORM = "0123456789abcdef0123456789abcdef";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], set: () => undefined }) }));

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const keysOn = () => {
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", SITE);
  vi.stubEnv("TURNSTILE_" + "SECRET_KEY", SECRET);
};

// what public_form_captcha_needed answers, and how often the caller asked
function service(answer: { data?: unknown; error?: { code: string } | null }) {
  const calls: number[] = [];
  const asked = async () => {
    calls.push(1);
    return { data: answer.data ?? null, error: answer.error ?? null };
  };
  return { asked, calls };
}

const siteverify = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const good = (action: string) => ({ success: true, hostname: "mexuzsystem.com", action, "error-codes": [] });

describe("the flood decision", () => {
  it("without the keys: nothing is shown or checked, and the database is not asked", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    vi.stubEnv("TURNSTILE_" + "SECRET_KEY", "");
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: true });
    expect(await mod.floodCaptchaSiteKey("form", s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("form", s.asked, {}, "203.0.113.7")).toEqual({ ok: true });
    expect(s.calls).toHaveLength(0);
  });

  it("not flooded: no widget, and a send passes without a token and without asking Cloudflare", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: false });
    const fetchImpl = siteverify(good("public_form"));
    expect(await mod.floodCaptchaSiteKey("widget", s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("widget", s.asked, {}, "203.0.113.7", fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(s.calls).toHaveLength(2);
  });

  it("flooded: the page gets the site key; a send without a token is refused with the flood message and the site key", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const { FLOOD_CAPTCHA_NEEDED } = await import("@/features/auth/turnstile");
    const s = service({ data: true });
    const fetchImpl = siteverify(good("public_form"));
    expect(await mod.floodCaptchaSiteKey("form", s.asked)).toBe(SITE);
    for (const body of [{}, { "cf-turnstile-response": "" }, { "cf-turnstile-response": 12 }]) {
      expect(await mod.floodCaptchaCheck("form", s.asked, body, null, fetchImpl as unknown as typeof fetch)).toEqual({
        ok: false,
        message: FLOOD_CAPTCHA_NEEDED,
        captcha: SITE,
        missing: true,
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("flooded: a malformed token is refused without a call; a token of another form is refused", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const { CAPTCHA_FAILED } = await import("@/features/auth/turnstile");
    const s = service({ data: true });
    const fetchImpl = siteverify(good("public_form"));
    expect(await mod.floodCaptchaCheck("card", s.asked, { "cf-turnstile-response": "has space" }, null, fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false, message: CAPTCHA_FAILED });
    expect(fetchImpl).not.toHaveBeenCalled();
    // a token made on the hosted form is not good on the card
    expect(await mod.floodCaptchaCheck("card", s.asked, { "cf-turnstile-response": TOKEN }, null, fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false, message: CAPTCHA_FAILED, captcha: SITE });
  });

  it("flooded: a good token of the same form passes; Cloudflare unreachable passes (as the sign-in)", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: true });
    for (const [kind, action] of Object.entries(mod.FLOOD_ACTIONS)) {
      const fetchImpl = siteverify(good(action));
      expect(await mod.floodCaptchaCheck(kind as never, s.asked, { "cf-turnstile-response": TOKEN }, "203.0.113.7", fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const down = vi.fn(async () => new Response("bad gateway", { status: 502 }));
      expect(await mod.floodCaptchaCheck(kind as never, s.asked, { "cf-turnstile-response": TOKEN }, null, down as unknown as typeof fetch)).toEqual({ ok: true });
    }
    expect(Object.values(mod.FLOOD_ACTIONS).sort()).toEqual(["card_form", "page_form", "public_form", "widget_form"]);
  });

  it("a failed flood read is no flood (fail open on the database, logged)", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ error: { code: "57014" } });
    expect(await mod.floodCaptchaSiteKey("page", s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("page", s.asked, {}, null)).toEqual({ ok: true });
  });
});

describe("the routes and pages", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("each submit route checks the flood before its submit, counts a refusal as spam and answers the site key", () => {
    for (const [file, rpc, kind] of [
      ["src/features/intake/server.ts", "intake_submit", "form"],
      ["src/features/site-widgets/public-server.ts", "site_widget_submit", "widget"],
      ["src/features/business-cards/public-server.ts", "business_card_submit", "card"],
      ["src/features/business-page/public-server.ts", "business_page_submit", "page"],
    ] as const) {
      const code = read(file);
      const check = code.search(new RegExp(`floodCaptchaCheck\\(\\s*"${kind}",\\s*\\(\\) => service\\.rpc\\("public_form_captcha_needed", \\{ p_kind: "${kind}", p_token: token, p_ip_hash: ipHash \\}\\)`));
      expect(check, file).toBeGreaterThan(0);
      // the real submit (is_spam as judged) comes after the check, and a refusal is handed to it as spam with nothing in it
      const real = code.lastIndexOf(`service.rpc("${rpc}"`);
      expect(real, file).toBeGreaterThan(check);
      const after = code.slice(check);
      if (kind === "form") {
        expect(after, file).toMatch(/if \(!flood\.ok\) \{\s*await service\.rpc\("intake_submit", \{ p_token: token, p_kind: kind, p_payload: \{\}, p_ip_hash: ipHash, p_user_agent: null, p_is_spam: true \}\);\s*return respond\(403, \{ ok: false, message: flood\.message, captcha: flood\.captcha \}\);/);
      } else {
        expect(after, file).toContain("p_payload: (flood.ok ? payload : {}) as unknown as Json,");
        expect(after, file).toContain("p_is_spam: !flood.ok || isSpam,");
        expect(after, file).toContain("if (!flood.ok) return json(403, { ok: false, message: flood.message, captcha: flood.captcha });");
      }
    }
  });

  it("the landing contact form, which always checks Turnstile itself, is not asked twice", () => {
    expect(read("src/features/landing/contact-server.ts")).toContain('token, "form", { captchaChecked: true })');
  });

  it("the four pages ask the flood, and pass the key to their form", () => {
    expect(read("src/app/f/[token]/page.tsx")).toMatch(/getPublicFormFloodCaptcha\(token, await headers\(\)\)[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/widget/[token]/page.tsx")).toMatch(/widgetFloodCaptcha\(token, ip\)[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/card/[token]/page.tsx")).toMatch(/cardFloodCaptcha\(token,[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/biz/[token]/page.tsx")).toMatch(/businessPageFloodCaptcha\(token,[\s\S]*captchaSiteKey=\{captchaSiteKey\} captchaAction=\{TURNSTILE_ACTIONS\.businessPage\}/);
  });

  it("the page's sender is the route's: the same keyed hash scope per form", () => {
    expect(read("src/features/intake/public-form.ts")).toContain('const sender = keyedIpHash(clientIp(headers), "intake", token);');
    expect(read("src/features/intake/server.ts")).toContain('keyedIpHash(clientIp(request.headers), "intake", token)');
    for (const [file, scope] of [
      ["src/features/site-widgets/public-server.ts", "widget"],
      ["src/features/business-cards/public-server.ts", "card"],
      ["src/features/business-page/public-server.ts", "bizpage"],
    ] as const) {
      const code = read(file);
      expect(code, file).toContain(`keyedHash(ip, "${scope}")`);
      expect(code, file).toMatch(/floodCaptchaSiteKey\("(?:widget|card|page)", \(\) => service\.rpc\("public_form_captcha_needed", \{ p_kind: "(?:widget|card|page)", p_token: token, p_ip_hash: keyedIpHash\(ip\) \}\)\)/);
      expect(code, file).toContain("const ipHash = keyedIpHash(clientIp(request.headers));");
    }
  });

  it("the flood module reads no key, makes no client and is handed none (RVW-104)", () => {
    const code = read("src/features/intake/flood-captcha-server.ts");
    expect(code.split("\n")[0]).toBe('import "server-only";');
    expect(code).not.toMatch(/supabase\/service|supabase-js|process\.env|SECRET_KEY|\.rpc\(/);
  });
});

describe("the policy", () => {
  it("Turnstile's origin on the four public form pages only, of all the customer pages", async () => {
    const { turnstileAllowed } = await import("@/lib/supabase/proxy");
    for (const path of [`/f/${FORM}`, `/f/widget/${FORM}`, `/f/card/${FORM}`, `/f/biz/${FORM}`]) {
      expect(turnstileAllowed(path, SITE), path).toBe(true);
      expect(turnstileAllowed(path, ""), path).toBe(false);
      expect(turnstileAllowed(path, undefined), path).toBe(false);
    }
    for (const path of [`/f/${FORM}/qr`, `/f/quote/${FORM}`, `/f/sign/${FORM}`, `/f/q/${FORM}`, `/f/statement/${FORM}`, `/f/book/${FORM}`, "/f/abc", `/f/widget/${FORM}x`, `/f/${FORM.toUpperCase()}`]) {
      expect(turnstileAllowed(path, SITE), path).toBe(false);
    }
  });
});
