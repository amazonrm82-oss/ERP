import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// RVW-272: a product image's signed link lives one minute, like every other file link of the private bucket
describe("product images: the signed link", () => {
  it("is made for 60 seconds", () => {
    const source = readFileSync(join(__dirname, "../../src/features/products/image-server.ts"), "utf8");
    expect(source).toMatch(/const LINK_SECONDS = 60;/);
    expect(source).toMatch(/createSignedUrls\([\s\S]*?LINK_SECONDS,?\s*\)/);
  });
});
