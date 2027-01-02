import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// CAP-12 (owner (509) א, 25 November 2026): Cloudflare Turnstile on the four public forms only during a flood. The database
// decides (public.public_form_captcha_needed, tests/db/400); these tests pin the server's decision around it, the token's
// binding to one form (cData), the four routes' answers and their order, the pages' policy, and that the secret stays in one
// file.

const SECRET = "0x4AAAAAAAsecretsecretsecretsecretsecret";
const SITE = "0x4AAAAAAAsitekeysitekey";
const TOKEN = "0.tokenTOKENtoken-_abc.def";
const FORM = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], set: () => undefined }) }));

// the service client the four public-server files make: every rpc goes to `rpcHandler`
type Rpc = { name: string; args: Record<string, unknown> };
let rpcCalls: Rpc[] = [];
let rpcHandler: (name: string, args: Record<string, unknown>) => { data?: unknown; error?: { code: string; hint?: string; message?: string } | null } = () => ({});
vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => ({
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      const answer = rpcHandler(name, args);
      return Promise.resolve({ data: answer.data ?? null, error: answer.error ?? null });
    },
  }),
}));

beforeEach(() => {
  vi.resetModules();
  rpcCalls = [];
  rpcHandler = () => ({});
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("INTAKE_IP_HASH_SECRET", "test-intake-secret");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
const good = (action: string, cdata?: string) => ({ success: true, hostname: "mexuzsystem.com", action, cdata, "error-codes": [] });

describe("the flood decision", () => {
  it("without the keys: nothing is shown or checked, and the database is not asked", async () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "");
    vi.stubEnv("TURNSTILE_" + "SECRET_KEY", "");
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: true });
    expect(await mod.floodCaptchaSiteKey("form", FORM, s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("form", FORM, s.asked, {}, "203.0.113.7")).toEqual({ ok: true });
    expect(s.calls).toHaveLength(0);
  });

  it("not flooded: no widget, and a send passes without a token and without asking Cloudflare", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: false });
    const fetchImpl = siteverify(good("widget_form"));
    expect(await mod.floodCaptchaSiteKey("widget", FORM, s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("widget", FORM, s.asked, {}, "203.0.113.7", fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(s.calls).toHaveLength(2);
  });

  it("flooded: the page gets the site key and the form's binding; a send without a token is refused with both", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const { FLOOD_CAPTCHA_NEEDED } = await import("@/features/auth/turnstile");
    const s = service({ data: true });
    const fetchImpl = siteverify(good("public_form"));
    const captcha = { siteKey: SITE, cData: mod.floodCaptchaBinding("form", FORM) };
    expect(await mod.floodCaptchaSiteKey("form", FORM, s.asked)).toEqual(captcha);
    for (const body of [{}, { "cf-turnstile-response": "" }, { "cf-turnstile-response": 12 }]) {
      expect(await mod.floodCaptchaCheck("form", FORM, s.asked, body, null, fetchImpl as unknown as typeof fetch)).toEqual({
        ok: false,
        message: FLOOD_CAPTCHA_NEEDED,
        captcha,
        missing: true,
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("the binding: 16 hex, the same for one form, different for another form or kind, nothing of the token in it", async () => {
    const { floodCaptchaBinding } = await import("@/features/intake/flood-captcha-server");
    const b = floodCaptchaBinding("form", FORM);
    expect(b).toMatch(/^[0-9a-f]{16}$/);
    expect(floodCaptchaBinding("form", FORM)).toBe(b);
    expect(floodCaptchaBinding("form", OTHER)).not.toBe(b);
    expect(floodCaptchaBinding("widget", FORM)).not.toBe(b);
    expect(FORM).not.toContain(b);
  });

  it("flooded: a malformed token, a token of another form kind, or of another form of the same kind, is refused", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const { CAPTCHA_FAILED } = await import("@/features/auth/turnstile");
    const s = service({ data: true });
    const bound = mod.floodCaptchaBinding("card", FORM);
    const malformed = siteverify(good("card_form", bound));
    expect(await mod.floodCaptchaCheck("card", FORM, s.asked, { "cf-turnstile-response": "has space" }, null, malformed as unknown as typeof fetch)).toMatchObject({ ok: false, message: CAPTCHA_FAILED });
    expect(malformed).not.toHaveBeenCalled();
    // a token made on the hosted form is not good on the card
    const otherAction = siteverify(good("public_form", bound));
    expect(await mod.floodCaptchaCheck("card", FORM, s.asked, { "cf-turnstile-response": TOKEN }, null, otherAction as unknown as typeof fetch)).toMatchObject({ ok: false, message: CAPTCHA_FAILED, captcha: { siteKey: SITE, cData: bound } });
    // a token made on another card, or without any binding, is not good on this one
    for (const cdata of [mod.floodCaptchaBinding("card", OTHER), undefined, ""]) {
      const fetchImpl = siteverify(good("card_form", cdata));
      expect(await mod.floodCaptchaCheck("card", FORM, s.asked, { "cf-turnstile-response": TOKEN }, null, fetchImpl as unknown as typeof fetch), String(cdata)).toMatchObject({ ok: false, message: CAPTCHA_FAILED });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });

  it("flooded: a good token of the same form passes; Cloudflare unreachable passes (as the sign-in)", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ data: true });
    for (const [kind, action] of Object.entries(mod.FLOOD_ACTIONS)) {
      const fetchImpl = siteverify(good(action, mod.floodCaptchaBinding(kind as never, FORM)));
      expect(await mod.floodCaptchaCheck(kind as never, FORM, s.asked, { "cf-turnstile-response": TOKEN }, "203.0.113.7", fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const down = vi.fn(async () => new Response("bad gateway", { status: 502 }));
      expect(await mod.floodCaptchaCheck(kind as never, FORM, s.asked, { "cf-turnstile-response": TOKEN }, null, down as unknown as typeof fetch)).toEqual({ ok: true });
    }
    expect(Object.values(mod.FLOOD_ACTIONS).sort()).toEqual(["card_form", "landing_form", "page_form", "public_form", "widget_form"]);
  });

  it("the four public form actions are never checked without a binding", async () => {
    keysOn();
    const { verifyTurnstileFor } = await import("@/features/auth/turnstile-server");
    for (const action of ["public_form", "widget_form", "card_form", "page_form", "landing_form"] as const) {
      const fetchImpl = siteverify(good(action));
      expect(await verifyTurnstileFor(TOKEN, action, null, fetchImpl as unknown as typeof fetch)).toMatchObject({ ok: false, missing: false });
      expect(await verifyTurnstileFor(TOKEN, action, null, fetchImpl as unknown as typeof fetch, "bad binding!")).toMatchObject({ ok: false });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
    // the sign-in's own check is unchanged (no binding asked)
    const signIn = siteverify(good("login"));
    expect(await verifyTurnstileFor(TOKEN, "login", null, signIn as unknown as typeof fetch)).toEqual({ ok: true });
  });

  it("a failed flood read is no flood (fail open on the database, logged)", async () => {
    keysOn();
    const mod = await import("@/features/intake/flood-captcha-server");
    const s = service({ error: { code: "57014" } });
    expect(await mod.floodCaptchaSiteKey("page", FORM, s.asked)).toBeNull();
    expect(await mod.floodCaptchaCheck("page", FORM, s.asked, {}, null)).toEqual({ ok: true });
  });
});

// The four submit routes, run with a fake service client.
const routes = {
  widget: { submit: "site_widget_submit", load: async () => (await import("@/features/site-widgets/public-server")).handleWidgetSubmit },
  card: { submit: "business_card_submit", load: async () => (await import("@/features/business-cards/public-server")).handleCardSubmit },
  page: { submit: "business_page_submit", load: async () => (await import("@/features/business-page/public-server")).handleBusinessPageSubmit },
  landing: { submit: "landing_page_submit", load: async () => (await import("@/features/landing-pages/public-server")).handleLandingPageSubmit },
} as const;

const post = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  new Request(`https://mexuzsystem.com/api/forms/x/${FORM}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.7", ...headers },
    body: JSON.stringify(body),
  });
const person = { full_name: "דנה כהן", phone: "050-1234567", started_at: Date.now() - 60_000 };

describe("the widget, card and business page routes", () => {
  for (const [kind, route] of Object.entries(routes)) {
    const flood = (flooded: boolean, submitError: { code: string; hint?: string } | null = null) => {
      rpcHandler = (name) => (name === "public_form_captcha_needed" ? { data: flooded } : name === route.submit ? { error: submitError } : {});
    };

    it(`${kind}: not flooded, the send goes through as before`, async () => {
      keysOn();
      flood(false);
      const res = await (await route.load())(post(person), FORM);
      expect(res.status).toBe(200);
      const submit = rpcCalls.find((c) => c.name === route.submit)!;
      expect(submit.args.p_is_spam).toBe(false);
      expect((submit.args.p_payload as Record<string, unknown>).full_name).toBe("דנה כהן");
    });

    it(`${kind}: flooded without a token, 403 with the key and binding; the submit got empty spam`, async () => {
      keysOn();
      flood(true);
      const { floodCaptchaBinding } = await import("@/features/intake/flood-captcha-server");
      const res = await (await route.load())(post(person), FORM);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, captcha: { siteKey: SITE, cData: floodCaptchaBinding(kind as never, FORM) } });
      const submit = rpcCalls.find((c) => c.name === route.submit)!;
      expect(submit.args).toMatchObject({ p_payload: {}, p_is_spam: true, p_user_agent: null });
    });

    it(`${kind}: the submit's not found, rate limit and closed answers win over the CAPTCHA`, async () => {
      keysOn();
      const handler = await route.load();
      flood(true, { code: "P0002" });
      expect((await handler(post(person), FORM)).status).toBe(404);
      flood(true, { code: "P0001", hint: "rate_limited" });
      expect((await handler(post(person), FORM)).status).toBe(429);
      flood(true, { code: "P0001", hint: "org:read_only" });
      const closed = await handler(post(person), FORM);
      expect(closed.status).toBe(503);
      expect(await closed.json()).not.toHaveProperty("captcha");
    });

    it(`${kind}: flooded with a good token of this form, the send goes through`, async () => {
      keysOn();
      flood(true);
      const { floodCaptchaBinding, FLOOD_ACTIONS } = await import("@/features/intake/flood-captcha-server");
      vi.stubGlobal("fetch", siteverify(good(FLOOD_ACTIONS[kind as "widget"], floodCaptchaBinding(kind as never, FORM))));
      const res = await (await route.load())(post({ ...person, "cf-turnstile-response": TOKEN }), FORM);
      expect(res.status).toBe(200);
      expect(rpcCalls.find((c) => c.name === route.submit)!.args.p_is_spam).toBe(false);
    });
  }
});

describe("the hosted form's route", () => {
  const load = async () => (await import("@/features/intake/server")).handleIntake;
  const flood = (submitError: { code: string; hint?: string } | null = null) => {
    rpcHandler = (name) => (name === "public_form_captcha_needed" ? { data: true } : name === "intake_submit" ? { error: submitError, data: { status: "spam" } } : {});
  };

  it("a fetch send without a token: JSON 403 with the key, CORS kept; a classic HTML post: 303 to the hosted form", async () => {
    keysOn();
    flood();
    const handleIntake = await load();
    const json = await handleIntake(post(person), FORM, "form");
    expect(json.status).toBe(403);
    expect(json.headers.get("access-control-allow-origin")).toBe("*");
    expect((await json.json()).captcha.siteKey).toBe(SITE);
    const html = await handleIntake(post(person, { accept: "text/html,application/xhtml+xml" }), FORM, "form");
    expect(html.status).toBe(303);
    expect(html.headers.get("location")).toBe(`https://mexuzsystem.com/f/${FORM}`);
    const spam = rpcCalls.filter((c) => c.name === "intake_submit");
    expect(spam).toHaveLength(2);
    for (const call of spam) expect(call.args).toMatchObject({ p_payload: {}, p_is_spam: true });
  });

  it("the submit's not found, rate limit and closed answers win over the CAPTCHA and the redirect", async () => {
    keysOn();
    const handleIntake = await load();
    for (const accept of ["application/json", "text/html"]) {
      flood({ code: "P0002" });
      expect((await handleIntake(post(person, { accept }), FORM, "form")).status).toBe(404);
      flood({ code: "P0001", hint: "rate_limited" });
      expect((await handleIntake(post(person, { accept }), FORM, "form")).status).toBe(429);
      flood({ code: "P0001", hint: "org:read_only" });
      const closed = await handleIntake(post(person, { accept }), FORM, "form");
      expect(closed.status).toBe(403);
      expect(await closed.json()).not.toHaveProperty("captcha");
    }
  });

  it("a webhook and the landing contact form are never asked", async () => {
    keysOn();
    flood();
    const handleIntake = await load();
    await handleIntake(post(person), FORM, "webhook");
    await handleIntake(post(person), FORM, "form", { captchaChecked: true });
    expect(rpcCalls.some((c) => c.name === "public_form_captcha_needed")).toBe(false);
  });
});

describe("the routes and pages, in the source", () => {
  const read = (p: string) => readFileSync(p, "utf8");

  it("each submit route asks the flood for its own form, before its submit", () => {
    for (const [file, rpc, kind] of [
      ["src/features/intake/server.ts", "intake_submit", "form"],
      ["src/features/site-widgets/public-server.ts", "site_widget_submit", "widget"],
      ["src/features/business-cards/public-server.ts", "business_card_submit", "card"],
      ["src/features/business-page/public-server.ts", "business_page_submit", "page"],
      ["src/features/landing-pages/public-server.ts", "landing_page_submit", "landing"],
    ] as const) {
      const code = read(file);
      const check = code.search(new RegExp(`floodCaptchaCheck\\(\\s*"${kind}",\\s*token,\\s*\\(\\) => service\\.rpc\\("public_form_captcha_needed", \\{ p_kind: "${kind}", p_token: token, p_ip_hash: ipHash \\}\\)`));
      expect(check, file).toBeGreaterThan(0);
      expect(code.lastIndexOf(`service.rpc("${rpc}"`), file).toBeGreaterThan(check);
    }
  });

  it("the landing contact form, which always checks Turnstile itself, is not asked twice", () => {
    expect(read("src/features/landing/contact-server.ts")).toContain('token, "form", { captchaChecked: true })');
  });

  it("the four pages ask the flood and pass the key and binding to their form; the widget carries the binding", () => {
    expect(read("src/app/f/[token]/page.tsx")).toMatch(/getPublicFormFloodCaptcha\(token, await headers\(\)\)[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/widget/[token]/page.tsx")).toMatch(/widgetFloodCaptcha\(token, ip\)[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/card/[token]/page.tsx")).toMatch(/cardFloodCaptcha\(token,[\s\S]*captchaSiteKey=\{captchaSiteKey\}/);
    expect(read("src/app/f/biz/[token]/page.tsx")).toMatch(/businessPageFloodCaptcha\(token,[\s\S]*captchaSiteKey=\{captchaSiteKey\} captchaAction=\{TURNSTILE_ACTIONS\.businessPage\}/);
    expect(read("src/app/f/lp/[token]/page.tsx")).toMatch(/landingPageFloodCaptcha\(token,[\s\S]*captchaSiteKey=\{captchaSiteKey\}\s*captchaAction=\{TURNSTILE_ACTIONS\.landingPage\}/);
    expect(read("src/features/intake/components/flood-captcha.tsx")).toContain("cData={captcha.cData}");
    expect(read("src/features/auth/components/turnstile-widget.tsx")).toContain("...(cData ? { cData } : {}),");
  });

  it("the page's sender is the route's: the same keyed hash scope per form", () => {
    expect(read("src/features/intake/public-form.ts")).toContain('const sender = keyedIpHash(clientIp(headers), "intake", token);');
    expect(read("src/features/intake/server.ts")).toContain('keyedIpHash(clientIp(request.headers), "intake", token)');
    for (const [file, scope] of [
      ["src/features/site-widgets/public-server.ts", "widget"],
      ["src/features/business-cards/public-server.ts", "card"],
      ["src/features/business-page/public-server.ts", "bizpage"],
      ["src/features/landing-pages/public-server.ts", "lpage"],
    ] as const) {
      const code = read(file);
      expect(code, file).toContain(`keyedHash(ip, "${scope}")`);
      expect(code, file).toMatch(/floodCaptchaSiteKey\("(?:widget|card|page|landing)", token, \(\) => service\.rpc\("public_form_captcha_needed", \{ p_kind: "(?:widget|card|page|landing)", p_token: token, p_ip_hash: keyedIpHash\(ip\) \}\)\)/);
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
    for (const path of [`/f/${FORM}`, `/f/widget/${FORM}`, `/f/card/${FORM}`, `/f/biz/${FORM}`, `/f/lp/${FORM}`]) {
      expect(turnstileAllowed(path, SITE), path).toBe(true);
      expect(turnstileAllowed(path, ""), path).toBe(false);
      expect(turnstileAllowed(path, undefined), path).toBe(false);
    }
    for (const path of [`/f/${FORM}/qr`, `/f/quote/${FORM}`, `/f/sign/${FORM}`, `/f/q/${FORM}`, `/f/statement/${FORM}`, `/f/book/${FORM}`, "/f/abc", `/f/widget/${FORM}x`, `/f/${FORM.toUpperCase()}`]) {
      expect(turnstileAllowed(path, SITE), path).toBe(false);
    }
  });
});
