import { describe, expect, it } from "vitest";

import { aiProvider, aiProviderName } from "@/features/ai/providers/select";

import { EVAL_CASES } from "./cases";
import { reportLines, runEval } from "./harness";

// AIX-06: the evaluation set against the configured provider (AI_PROVIDER, its key). Run only by scripts/ai-eval.mjs,
// never by `npm run test:unit` or CI. Prints ids, codes and rates only, never a prompt or an answer.

const only = process.env.AI_EVAL_ONLY?.trim();

describe("AIX-06 evaluation against the configured provider", () => {
  it("every capability reaches its threshold", async () => {
    const provider = aiProvider();
    if (!provider) throw new Error(`no AI provider is configured (AI_PROVIDER=${aiProviderName() ?? "unset"})`);
    const report = await runEval((request) => provider.complete(request), EVAL_CASES, {
      only: only ? (c) => c.capability === only || c.id === only : undefined,
    });
    for (const line of reportLines(report)) process.stdout.write(`${line}\n`);
    expect(report.ok).toBe(true);
  }, 30 * 60_000);
});
