// CAP-13 / owner (819) ב: what an incoming webhook hands intake_submit as custom values, and that the database's list of
// types it never takes is the public form's (FORM_NEVER_TYPES).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FORM_NEVER_TYPES } from "@/features/intake/fields";
import {
  WEBHOOK_MAX_CUSTOM_INPUTS,
  WEBHOOK_MAX_CUSTOM_ITEMS,
  WEBHOOK_MAX_CUSTOM_TEXT,
  WEBHOOK_READ_NAMES,
  webhookCustomInputs,
} from "@/features/intake/webhook-format";

describe("webhookCustomInputs", () => {
  it("leaves out the names the intake already reads and keeps the rest by the sender's name", () => {
    const out = webhookCustomInputs({
      name: "דנה",
      phone: "050",
      last_name: "כהן",
      utm_source: "fb",
      page_url: "https://x.co",
      "תקציב": " 5000 ",
      cf_budget: 7,
      "cf:agree": true,
      tags: ["a", 2, null, { x: 1 }],
      empty: "  ",
      nested: { a: 1 },
    });
    expect(out).toEqual({ "תקציב": "5000", cf_budget: 7, "cf:agree": true, tags: ["a", "2"] });
    for (const name of ["name", "phone", "last_name", "utm_source", "page_url", "referer"]) expect(WEBHOOK_READ_NAMES.has(name)).toBe(true);
  });

  it("passes a bare key on by the sender's name, for the database to match (owner (838) ב)", () => {
    expect(webhookCustomInputs({ budget: "100", Budget: "200" })).toEqual({ budget: "100", Budget: "200" });
  });

  it("caps the count, the list items and the text", () => {
    const body: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) body[`field${i}`] = "x";
    expect(Object.keys(webhookCustomInputs(body))).toHaveLength(WEBHOOK_MAX_CUSTOM_INPUTS);
    const long = webhookCustomInputs({ list: Array.from({ length: 70 }, (_, i) => `v${i}`), "פירוט": "א".repeat(6000) });
    expect(long.list).toHaveLength(WEBHOOK_MAX_CUSTOM_ITEMS);
    expect(Array.from(long["פירוט"] as string)).toHaveLength(WEBHOOK_MAX_CUSTOM_TEXT);
  });

  it("drops control characters from names and skips a blank name", () => {
    expect(webhookCustomInputs({ "a\nb": "1", "   ": "2", "\u0001": "3" })).toEqual({ "a b": "1" });
  });

  it("the database never takes the types a public form never shows", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const file = readdirSync(dir).filter((f) => f.endsWith("_webhook_custom_fields.sql")).sort().at(-1)!;
    const sql = readFileSync(join(dir, file), "utf8");
    // the one list, in app.intake_webhook_takes (read for the block list and again on the chosen field)
    const match = /p_type not in \(([^)]*)\)/.exec(sql);
    expect(match).not.toBeNull();
    const listed = [...match![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([...FORM_NEVER_TYPES].sort());
  });
});
