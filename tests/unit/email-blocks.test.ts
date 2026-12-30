import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EMAIL_STARTERS, emailBlocksText, moveToGap, parseEmailBlocks, type EmailBlock } from "@/features/message-templates/email-blocks";
import { emailBlocksHtml, emailHtml } from "@/features/messaging/providers/resend";

const cases = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/email-blocks.json"), "utf8")) as { blocks: EmailBlock[]; text: string; ok: boolean }[];

describe("email blocks (CMP-05)", () => {
  it("the text and the rule equal the database's (shared fixture)", () => {
    for (const c of cases) {
      expect(emailBlocksText(c.blocks), JSON.stringify(c.blocks)).toBe(c.text);
      expect(parseEmailBlocks(c.blocks) !== null, JSON.stringify(c.blocks)).toBe(c.ok);
    }
  });

  it("every starter template keeps the rule", () => {
    for (const starter of EMAIL_STARTERS) expect(parseEmailBlocks(starter.blocks), starter.key).not.toBeNull();
  });

  const blocks: EmailBlock[] = [
    { type: "heading", text: "שלום <דנה>" },
    { type: "text", text: "שורה\nשנייה & עוד" },
    { type: "button", label: "לפרטים", url: "https://example.com/offer" },
    { type: "divider" },
  ];
  const envelope = "\n\nהעסק · 03-5550000\nלהסרה מרשימת התפוצה: https://mexuz.test/f/unsub/abc";

  it("draws the blocks with every text escaped, the button a link only when listed, and the rest after them", () => {
    const text = emailBlocksText(blocks) + envelope;
    const html = emailBlocksHtml(blocks, text, ["https://example.com/offer", "https://mexuz.test/f/unsub/abc"])!;
    expect(html).toContain("<h2");
    expect(html).toContain("שלום &lt;דנה&gt;");
    expect(html).toContain("שורה<br>\nשנייה &amp; עוד");
    expect(html).toMatch(/<a href="https:\/\/example\.com\/offer"[^>]*>לפרטים<\/a>/);
    expect(html).toContain("<hr");
    expect(html).toMatch(/<a href="https:\/\/mexuz\.test\/f\/unsub\/abc"/);
    expect(html).not.toContain("<script");
    // a button the composer did not list is plain text
    const unlisted = emailBlocksHtml(blocks, text, [])!;
    expect(unlisted).not.toContain('href="https://example.com/offer"');
  });

  it("falls back to the text-only part when the text does not start with the blocks", () => {
    expect(emailBlocksHtml(blocks, "טקסט אחר", [])).toBeNull();
    expect(emailBlocksHtml([{ type: "button", label: "x", url: "javascript:alert(1)" } as EmailBlock], "x\njavascript:alert(1)", ["javascript:alert(1)"])).toBeNull();
    expect(emailHtml("שלום")).toContain("שלום");
  });
});

describe("email blocks drag and drop (CMP-05, owner 1099 א)", () => {
  // the up / down buttons: one swap per step, as the editor's move()
  const bySteps = <T,>(items: readonly T[], from: number, to: number): T[] => {
    const next = [...items];
    let at = from;
    while (at !== to) {
      const step = to > at ? 1 : -1;
      [next[at], next[at + step]] = [next[at + step], next[at]];
      at += step;
    }
    return next;
  };

  it("dropping into a gap gives the same order as moving step by step", () => {
    for (let n = 1; n <= 7; n++) {
      const items = Array.from({ length: n }, (_, i) => `b${i}`);
      for (let from = 0; from < n; from++) {
        for (let gap = 0; gap <= n; gap++) {
          const to = gap > from ? gap - 1 : gap;
          expect(moveToGap(items, from, gap), `${n} ${from} ${gap}`).toEqual(bySteps(items, from, to));
        }
      }
    }
  });

  it("never changes the list it is given, and ignores an index out of range", () => {
    const items = ["a", "b", "c"];
    expect(moveToGap(items, 0, 3)).toEqual(["b", "c", "a"]);
    expect(items).toEqual(["a", "b", "c"]);
    expect(moveToGap(items, 3, 0)).toEqual(items);
    expect(moveToGap(items, -1, 0)).toEqual(items);
    expect(moveToGap(items, 0, 4)).toEqual(items);
    expect(moveToGap(items, 1.5, 0)).toEqual(items);
  });
});
