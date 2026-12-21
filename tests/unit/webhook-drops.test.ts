// RVW-189 / owner (816) ג: the webhooks settings page's "events not sent" line. A failed or malformed answer hides the card;
// it never breaks the page.
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseWebhookDropSummary, webhookDropLines } from "@/features/webhooks/model";

describe("webhook drop summary", () => {
  it("reads only an allowed answer, counts as whole numbers above 0", () => {
    expect(parseWebhookDropSummary(null)).toBeNull();
    expect(parseWebhookDropSummary({ allowed: false })).toBeNull();
    expect(parseWebhookDropSummary("x")).toBeNull();
    expect(parseWebhookDropSummary({ allowed: true, not_writable: 3, no_api_access: "7" })).toEqual({ not_writable: 3, no_api_access: 0 });
    expect(parseWebhookDropSummary({ allowed: true, not_writable: -1, no_api_access: 2.9 })).toEqual({ not_writable: 0, no_api_access: 2 });
  });

  it("one Hebrew line per reason with a count", () => {
    expect(webhookDropLines(null)).toEqual([]);
    expect(webhookDropLines({ not_writable: 0, no_api_access: 0 })).toEqual([]);
    expect(webhookDropLines({ not_writable: 1, no_api_access: 12 })).toEqual([
      "אירוע אחד לא נשלח ב-7 הימים האחרונים: העסק לא יכול לכתוב כרגע",
      "12 אירועים לא נשלחו ב-7 הימים האחרונים: אין API בחבילה",
    ]);
  });

  it("a failed read is logged and returns null, never thrown (no must())", () => {
    const source = readFileSync(path.resolve(__dirname, "../../src/features/webhooks/queries.ts"), "utf8");
    const body = source.slice(source.indexOf("export async function getWebhookDropSummary"));
    const fn = body.slice(0, body.indexOf("\n}\n") + 2);
    expect(fn).not.toContain("must(");
    expect(fn).toContain("serverLog(");
    expect(fn).toMatch(/if \(error\)[\s\S]*return null;/);
  });
});
