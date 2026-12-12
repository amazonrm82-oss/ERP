#!/usr/bin/env node
// AIX-06: runs the fixed Hebrew AI evaluation set (tests/ai-eval/cases.ts) against the configured model provider and
// fails (exit 1) when any capability is below its threshold or a critical case failed. How and when: docs/ai-eval.md.
//
//   AI_PROVIDER=anthropic ANTHROPIC_API_KEY=… node scripts/ai-eval.mjs            the whole set (real calls, real cost)
//   AI_PROVIDER=anthropic ANTHROPIC_API_KEY=… node scripts/ai-eval.mjs draft_message   one capability (or one case id)
//
// It calls the provider directly: no database, no credit is taken, nothing is stored. The output holds ids, codes and
// rates only, never a prompt or an answer. Never run in CI by default (it costs money and needs the key).

import { spawnSync } from "node:child_process";

const provider = (process.env.AI_PROVIDER ?? "").trim().toLowerCase();
if (provider === "") {
  console.error("AI_PROVIDER is not set (anthropic for the real run, fake only to check the harness).");
  process.exit(2);
}
if (provider === "anthropic" && !(process.env.ANTHROPIC_API_KEY ?? "").trim()) {
  console.error("ANTHROPIC_API_KEY is not set: the real evaluation needs the key.");
  process.exit(2);
}

const only = process.argv[2];
const result = spawnSync("npx", ["vitest", "run", "--config", "vitest.ai-eval.config.mts", "--reporter", "verbose"], {
  stdio: "inherit",
  env: { ...process.env, ...(only ? { AI_EVAL_ONLY: only } : {}) },
});
process.exit(result.status ?? 1);
