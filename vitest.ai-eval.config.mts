import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// AIX-06: the AI evaluation set against the configured provider. Run by scripts/ai-eval.mjs only (not by test:unit or CI).
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/unit/server-only.ts", import.meta.url)),
    },
  },
  test: {
    include: ["tests/ai-eval/**/*.eval.ts"],
    testTimeout: 30 * 60_000,
  },
});
