import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

// A record file's thumbnail link lives one minute, like every other file link of the private bucket
describe("record file thumbnails: the signed link", () => {
  it("is made for 60 seconds", () => {
    const source = read("src/features/files/queries.ts");
    expect(source).toMatch(/const THUMBNAIL_LINK_SECONDS = 60;/);
    expect(source).toMatch(/createSignedUrls\([\s\S]*?THUMBNAIL_LINK_SECONDS,?\s*\)/);
  });

  it("is drawn per request into an eager image, never cached or lazily loaded", () => {
    expect(read("src/features/files/queries.ts")).not.toMatch(/unstable_cache|"use cache"/);
    const card = read("src/features/files/components/record-files.tsx");
    expect(card).not.toMatch(/"use client"|unstable_cache|"use cache"/);
    expect(card).toMatch(/<img src=\{file\.thumbnailUrl\}/);
    expect(card).not.toMatch(/loading="lazy"/);
  });
});
