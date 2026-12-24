import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  AI_ACTION_LABELS,
  AI_ACTIONS,
  AI_MAX_INPUT_CHARS,
  AI_MAX_INPUT_WORDS,
  isAiAction,
  trimAiInput,
  trimToNewestChars,
  trimToNewestWords,
} from "@/features/ai/actions";
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_DEFAULT_MODELS,
  ANTHROPIC_FALLBACK_BETA,
  ANTHROPIC_TIER_SETTINGS,
  anthropicModelFor,
  createAnthropicProvider,
  failedBeforeConnection,
} from "@/features/ai/providers/anthropic";
import { createFakeAiProvider } from "@/features/ai/providers/fake";
import { aiProvider } from "@/features/ai/providers/select";

vi.mock("server-only", () => ({}));

// AI-01 / AI-02: the closed action table, the 3,000-word cap, the provider choice and the Anthropic adapter.

const root = join(__dirname, "..", "..");
const KEY = ["ANTHROPIC", "API", "KEY"].join("_");
const ENV = { [KEY]: "sk-ant-test" };
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const request = { tier: "summary" as const, system: "s", input: "שלום עולם", maxTokens: 100 };

describe("AI-02: the closed list of actions", () => {
  it("equals app.ai_action_credits() in its latest migration, one credit each, and every kind has a tier and a label", () => {
    // BIZ-06: the newest migration that defines the function wins (ai_card_scan added card_scan)
    const dir = join(root, "supabase", "migrations");
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => /create or replace function app\.ai_action_credits\(\)/.test(readFileSync(join(dir, f), "utf8")));
    expect(defining.length).toBeGreaterThan(0);
    const sql = readFileSync(join(dir, defining.at(-1)!), "utf8");
    const body = sql.match(/function app\.ai_action_credits\(\)[\s\S]*?select '(\{[\s\S]*?\})'::jsonb/);
    expect(body).not.toBeNull();
    const credits = JSON.parse(body![1]) as Record<string, number>;
    expect(credits).toEqual(Object.fromEntries(Object.entries(AI_ACTIONS).map(([k, v]) => [k, v.credits])));
    for (const [key, value] of Object.entries(AI_ACTIONS)) {
      // owner (866) ב: the document scan weighs 2; every other kind 1
      expect(value.credits).toBe(key === "document_scan" ? 2 : 1);
      expect(["short", "summary"]).toContain(value.tier);
      expect(AI_ACTION_LABELS[key as keyof typeof AI_ACTIONS]).toBeTruthy();
    }
    expect(AI_ACTIONS.record_summary.tier).toBe("summary");
    expect(isAiAction("record_summary")).toBe(true);
    expect(isAiAction("toString")).toBe(false);
    expect(isAiAction("write_poem")).toBe(false);
  });
});

describe("AI-01 (owner (691) א): the newest 3,000 words", () => {
  it("keeps short text as is", () => {
    expect(trimToNewestWords("  a b  c ")).toEqual({ text: "  a b  c ", trimmed: false });
    expect(trimToNewestWords("")).toEqual({ text: "", trimmed: false });
  });

  it("cuts from the start by words, keeping the newest part and its spacing", () => {
    expect(trimToNewestWords("one two  three\nfour", 2)).toEqual({ text: "three\nfour", trimmed: true });
    expect(trimToNewestWords("a b", 0)).toEqual({ text: "", trimmed: true });
    const words = Array.from({ length: AI_MAX_INPUT_WORDS + 5 }, (_, i) => `מילה${i}`);
    const result = trimToNewestWords(words.join(" "));
    expect(result.trimmed).toBe(true);
    expect(result.text.split(" ")).toHaveLength(AI_MAX_INPUT_WORDS);
    expect(result.text.startsWith("מילה5 ")).toBe(true);
    expect(result.text.endsWith(`מילה${AI_MAX_INPUT_WORDS + 4}`)).toBe(true);
  });

  it("review M2: also keeps only the newest 40,000 characters, never half a surrogate pair", () => {
    expect(trimToNewestChars("abcdef", 3)).toEqual({ text: "def", trimmed: true });
    expect(trimToNewestChars("abc", 3)).toEqual({ text: "abc", trimmed: false });
    // "😀" is two code units: a cut inside it drops the orphan half
    expect(trimToNewestChars("x😀yz", 3)).toEqual({ text: "yz", trimmed: true });
    const long = "א".repeat(AI_MAX_INPUT_CHARS + 10); // one word, well under 3,000 words
    const result = trimAiInput(long);
    expect(result).toEqual({ text: "א".repeat(AI_MAX_INPUT_CHARS), trimmed: true });
    expect(trimAiInput("short text")).toEqual({ text: "short text", trimmed: false });
    const many = Array.from({ length: AI_MAX_INPUT_WORDS + 1 }, () => "w").join(" ");
    expect(trimAiInput(many).trimmed).toBe(true);
  });
});

describe("AI-01: the provider choice", () => {
  it("is none without AI_PROVIDER or with an unknown one; the fake only off production and preview", () => {
    expect(aiProvider({})).toBeNull();
    expect(aiProvider({ AI_PROVIDER: "openai" })).toBeNull();
    expect(aiProvider({ AI_PROVIDER: "fake" })?.name).toBe("fake");
    expect(aiProvider({ AI_PROVIDER: "fake", VERCEL_ENV: "development" })?.name).toBe("fake");
    expect(aiProvider({ AI_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(aiProvider({ AI_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(aiProvider({ AI_PROVIDER: "anthropic" })).toBeNull();
    expect(aiProvider({ AI_PROVIDER: "anthropic", ...ENV, VERCEL_ENV: "production" })?.name).toBe("anthropic");
  });

  it("the fake answers by tier and calls no network", async () => {
    const result = await createFakeAiProvider().complete({ ...request, tier: "short" });
    expect(result).toMatchObject({ ok: true, model: "fake-short", inputTokens: 2 });
  });
});

describe("AI-01 (owner (692) ג): the Anthropic adapter", () => {
  it("maps tiers to Haiku and Sonnet, with plain-id env overrides only", () => {
    expect(ANTHROPIC_DEFAULT_MODELS).toEqual({ short: "claude-haiku-5-5", summary: "claude-sonnet-5-5" });
    expect(anthropicModelFor("short", {})).toBe("claude-haiku-5-5");
    expect(anthropicModelFor("summary", { AI_MODEL_SUMMARY: "claude-opus-5-5" })).toBe("claude-opus-5-5");
    expect(anthropicModelFor("short", { AI_MODEL_SHORT: "bad model; drop" })).toBe("claude-haiku-5-5");
  });

  it("posts one Messages request with the key and version, and reads the text, model and tokens", async () => {
    const fetch = vi.fn(async () =>
      answer({ model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "סיכום" }], usage: { input_tokens: 12, output_tokens: 3 } }),
    );
    const log = vi.fn();
    const result = await createAnthropicProvider(ENV, { fetch, log })!.complete(request);
    expect(result).toEqual({ ok: true, text: "סיכום", model: "claude-sonnet-5-5", inputTokens: 12, outputTokens: 3, cut: false });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-ant-test");
    expect(headers["anthropic-version"]).toBe(ANTHROPIC_API_VERSION);
    expect(headers["anthropic-beta"]).toBe(ANTHROPIC_FALLBACK_BETA);
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 100,
      system: "s",
      messages: [{ role: "user", content: "שלום עולם" }],
      output_config: { effort: "medium" },
      fallbacks: "default",
    });
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("temperature");
    expect(log).not.toHaveBeenCalled();
  });

  it("review M1: short tier = Haiku at low effort, no fallback; per-tier max_tokens and timeouts; thinking blocks skipped", async () => {
    expect(ANTHROPIC_TIER_SETTINGS).toEqual({
      short: { effort: "low", maxTokens: 8000, timeoutMs: 30000 },
      summary: { effort: "medium", maxTokens: 16000, timeoutMs: 60000 },
    });
    const fetch = vi.fn(async () =>
      answer({ model: "claude-haiku-5-5", stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "קצר" }], usage: { input_tokens: 5, output_tokens: 2 } }),
    );
    const result = await createAnthropicProvider(ENV, { fetch })!.complete({ tier: "short", system: "s", input: "x" });
    expect(result).toMatchObject({ ok: true, text: "קצר", model: "claude-haiku-5-5" });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ model: "claude-haiku-5-5", max_tokens: 8000, system: "s", messages: [{ role: "user", content: "x" }], output_config: { effort: "low" } });
    expect((init.headers as Record<string, string>)["anthropic-beta"]).toBeUndefined();
  });

  it("review M1: stop_reason max_tokens = cut with text, provider_error without", async () => {
    const run = async (content: unknown[]) =>
      createAnthropicProvider(ENV, { fetch: async () => answer({ stop_reason: "max_tokens", content, usage: { input_tokens: 1, output_tokens: 9 } }), log: vi.fn() })!.complete(request);
    expect(await run([{ type: "text", text: "חלקי" }])).toMatchObject({ ok: true, text: "חלקי", cut: true });
    expect(await run([{ type: "thinking", thinking: "" }])).toMatchObject({ ok: false, code: "provider_error" });
  });

  it("is no provider without a key", () => {
    expect(createAnthropicProvider({})).toBeNull();
    expect(createAnthropicProvider({ [KEY]: "  " })).toBeNull();
  });

  it("tells not_sent, refused, provider_error and timeout apart, and never logs the text or the key", async () => {
    const log = vi.fn();
    const run = async (fetch: typeof globalThis.fetch) => createAnthropicProvider(ENV, { fetch, log })!.complete(request);
    expect(await run(async () => answer({ error: {} }, 400))).toMatchObject({ ok: false, code: "not_sent" });
    expect(await run(async () => answer({ error: {} }, 401))).toMatchObject({ ok: false, code: "not_sent" });
    expect(await run(async () => answer({ error: {} }, 429))).toMatchObject({ ok: false, code: "provider_error" });
    // review L1: 529 = overloaded, nothing ran
    expect(await run(async () => answer({ error: {} }, 529))).toMatchObject({ ok: false, code: "not_sent" });
    expect(await run(async () => answer({ error: {} }, 500))).toMatchObject({ ok: false, code: "provider_error" });
    expect(await run(async () => answer({ stop_reason: "refusal", content: [], usage: { input_tokens: 4, output_tokens: 0 } }))).toMatchObject({ ok: false, code: "refused", inputTokens: 4 });
    expect(await run(async () => new Response("not json", { status: 200 }))).toMatchObject({ ok: false, code: "provider_error" });
    // review L1: a failure before a connection = not_sent; any other network failure keeps the credit
    const before = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) });
    expect(await run(async () => { throw before; })).toMatchObject({ ok: false, code: "not_sent" });
    const after = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
    expect(await run(async () => { throw after; })).toMatchObject({ ok: false, code: "provider_error" });
    expect(await run(async () => { throw new TypeError("fetch failed"); })).toMatchObject({ ok: false, code: "provider_error" });
    expect(failedBeforeConnection({ code: "ECONNREFUSED" })).toBe(true);
    expect(failedBeforeConnection(null)).toBe(false);
    expect(await run(async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); })).toMatchObject({ ok: false, code: "timeout" });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain("שלום");
    expect(logged).not.toContain("sk-ant-test");
  });
});

describe("review H1: the finish token stays on the server", () => {
  it("run-server.ts passes it to ai_usage_finish and never returns it", () => {
    const code = readFileSync(join(root, "src", "features", "ai", "run-server.ts"), "utf8");
    expect(code).toContain("p_token: finishToken");
    expect(code).toMatch(/^import "server-only";/);
    expect(code).not.toMatch(/return \{[^}]*finishToken/);
  });
});

describe("AI-01: the key is read in one file only", () => {
  it("no other source file names it, and lint refuses it elsewhere", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : /\.(tsx?|mjs|js)$/.test(d.name) ? [join(dir, d.name)] : []));
    const readers = walk(join(root, "src")).filter((file) => readFileSync(file, "utf8").includes(KEY));
    expect(readers.map((f) => f.slice(root.length + 1))).toEqual(["src/features/ai/providers/anthropic.ts"]);
    const lint = readFileSync(join(root, "eslint.config.mjs"), "utf8");
    expect(lint).toContain(`const ANTHROPIC_ADAPTER = "src/features/ai/providers/anthropic.ts"`);
    expect(lint).toContain("const baseSelectors = [...readAndDesignSelectors, ...anthropicKeySelectors]");
  });

  it("no client component reaches the provider layer", () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : /\.tsx?$/.test(d.name) ? [join(dir, d.name)] : []));
    for (const file of walk(join(root, "src"))) {
      const text = readFileSync(file, "utf8");
      if (!/^["']use client["']/m.test(text)) continue;
      expect(text, file).not.toMatch(/features\/ai\/(providers|run-server)/);
    }
  });
});
