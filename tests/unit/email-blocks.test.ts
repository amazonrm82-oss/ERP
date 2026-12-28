import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { EMAIL_STARTERS, emailBlocksText, parseEmailBlocks, type EmailBlock } from "@/features/message-templates/email-blocks";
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
