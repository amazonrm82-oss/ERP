import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { blockFromInput, HIDDEN_CHARACTERS, landingBlocksProblem, landingTextOk, MAX_BLOCKS, readBlocks } from "@/features/landing-pages/model";
import { publicLandingPageFrom } from "@/features/landing-pages/public";
import { blocksFromForm, landingPageSchema, newLandingPageSchema } from "@/features/landing-pages/schema";
import { LANDING_TEMPLATE_KEYS, LANDING_TEMPLATES, landingTemplate } from "@/features/landing-pages/templates";
import { PREVIEW_TEXTS } from "@/lib/link-preview";
import { PLAN_VALUES } from "@/lib/plan-keys";

// CMP-06 (owner (1139) ב): landing pages from fixed templates under our own domain. The TS mirrors of the migration's closed
// lists and checks, the reader of the public answer, and the DRAFT template texts.

function migration(suffix: string): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith(suffix));
  expect(file, suffix).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
}

describe("landing page templates (CMP-06)", () => {
  it("the template list equals the table's check", () => {
    const sql = migration("_landing_pages.sql");
    const check = /template\s+text not null default 'classic' check \(template in \(([^)]*)\)\)/.exec(sql)?.[1];
    expect(check).toBeDefined();
    const keys = [...(check as string).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(keys).toEqual([...LANDING_TEMPLATE_KEYS]);
  });

  it("every template's DRAFT texts pass the page's own rules", () => {
    for (const t of LANDING_TEMPLATES) {
      expect(landingBlocksProblem(t.draft.blocks), t.key).toBeNull();
      expect(t.draft.blocks.length).toBeLessThanOrEqual(MAX_BLOCKS);
      const parsed = landingPageSchema.safeParse({
        name: "דף",
        template: t.key,
        headline: t.draft.headline,
        subheadline: t.draft.subheadline ?? "",
        button_label: t.draft.buttonLabel,
        thanks_text: t.draft.thanks ?? "",
        show_phone: true,
        show_whatsapp: true,
        show_form: true,
        assign_mode: "round_robin",
        owner_id: "",
        team_id: "",
        is_active: false,
      });
      expect(parsed.success, t.key).toBe(true);
    }
    expect(landingTemplate("nope").key).toBe("classic");
  });
});

describe("landing page blocks (mirror of app.landing_page_blocks_ok)", () => {
  it("accepts the closed shape and refuses anything else", () => {
    expect(landingBlocksProblem([])).toBeNull();
    expect(landingBlocksProblem([{ title: "כותרת", body: "שורה\nשורה" }, { body: "רק טקסט" }])).toBeNull();
    const bad: unknown[] = [
      { body: "x" },
      [{ body: "" }],
      [{ body: "x", extra: 1 }],
      [{ title: "", body: "x" }],
      [{ title: 5, body: "x" }],
      [{ body: " רווח" }],
      [{ body: "x\n" }],
      [{ title: "a\tb", body: "x" }],
      [{ body: "a\tb" }],
      Array.from({ length: 7 }, () => ({ body: "x" })),
      ["x"],
      [{ body: "x".repeat(1001) }],
      [{ title: "x".repeat(81), body: "x" }],
    ];
    for (const blocks of bad) expect(landingBlocksProblem(blocks), JSON.stringify(blocks).slice(0, 50)).not.toBeNull();
  });

  it("reads what the editor typed: trimmed, empty dropped, line breaks kept", () => {
    expect(blockFromInput("  ", "  ")).toBeNull();
    expect(blockFromInput(" כותרת  ארוכה ", "\r\nשורה  \r\nשניה\n\n")).toEqual({ title: "כותרת ארוכה", body: "שורה\nשניה" });
    expect(blockFromInput("", "טקסט")).toEqual({ body: "טקסט" });
    const form = new FormData();
    form.set("block_title_0", "א");
    form.set("block_body_0", "גוף");
    form.set("block_body_2", "שלישי");
    expect(blocksFromForm(form)).toEqual({ ok: true, blocks: [{ title: "א", body: "גוף" }, { body: "שלישי" }] });
    const titleOnly = new FormData();
    titleOnly.set("block_title_1", "בלי טקסט");
    expect(blocksFromForm(titleOnly).ok).toBe(false);
    expect(readBlocks([{ body: "x" }, { title: 3, body: "y" }, "z", { body: "" }])).toEqual([{ body: "x" }, { body: "y" }]);
  });

  it("refuses format, direction and zero-width characters like the database (review L3)", () => {
    for (const ch of ["\u200f", "\u202e", "\ufeff", "\u2066", "\u200b", "\u061c", "\u00ad", "\u2060", "\u{e0001}"]) {
      expect(landingTextOk(`א${ch}ב`), ch).toBe(false);
      expect(landingBlocksProblem([{ body: `א${ch}ב` }])).toBe("hidden");
      expect(landingBlocksProblem([{ title: `א${ch}ב`, body: "x" }])).toBe("hidden");
    }
    expect(landingTextOk("א\nב", true)).toBe(true);
    expect(landingTextOk("א\nב")).toBe(false);
    expect(landingTextOk(null)).toBe(true);
    const base = { name: "דף", template: "classic", headline: "כותרת", subheadline: "", button_label: "שלחו", thanks_text: "", show_phone: true, show_whatsapp: true, show_form: true, assign_mode: "round_robin", owner_id: "", team_id: "", is_active: false };
    for (const field of ["headline", "subheadline", "button_label", "thanks_text"]) {
      const parsed = landingPageSchema.safeParse({ ...base, [field]: "א\u202eב" });
      expect(parsed.success, field).toBe(false);
      expect(parsed.error?.issues[0].message).toBe(HIDDEN_CHARACTERS);
    }
    const form = new FormData();
    form.set("block_body_0", "א\u200fב");
    expect(blocksFromForm(form)).toEqual({ ok: false, message: HIDDEN_CHARACTERS });
  });

  it("the TS class is WEB-05's class, the one the SQL rule reads", () => {
    const sql = migration("_landing_pages.sql");
    expect(sql).toMatch(/app\.landing_page_text_ok[\s\S]*app\.signup_invisible_class\(\)/);
    expect(readFileSync(join(process.cwd(), "src/features/landing-pages/model.ts"), "utf8")).toContain('import { INVISIBLE_CLASS } from "@/features/signup-emails/email"');
  });

  it("the new-page form needs a name and a listed template", () => {
    expect(newLandingPageSchema.safeParse({ name: "  קמפיין\u0007 קיץ ", template: "offer" })).toMatchObject({ success: true, data: { name: "קמפיין קיץ" } });
    expect(newLandingPageSchema.safeParse({ name: "", template: "offer" }).success).toBe(false);
    expect(newLandingPageSchema.safeParse({ name: "x", template: "fancy" }).success).toBe(false);
  });
});

describe("the public answer (landing_page_public)", () => {
  it("reads only the public fields, safely", () => {
    const page = publicLandingPageFrom({
      business: "סטודיו",
      brand: { logo: "org/1", color: "#123456" },
      built_with: true,
      template: "event",
      headline: "ערב פתוח",
      subheadline: "לכל המשפחה",
      blocks: [{ title: "מתי", body: "יום ג'" }, { nope: 1 }],
      button_label: "להרשמה",
      thanks: "נרשמתם",
      phone: "03-5551234",
      whatsapp: "97235551234",
      form: true,
      image: "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002",
    });
    expect(page).toEqual({
      business: "סטודיו",
      brand: { logoPath: "org/1", color: "#123456" },
      builtWith: true,
      template: "event",
      headline: "ערב פתוח",
      subheadline: "לכל המשפחה",
      blocks: [{ title: "מתי", body: "יום ג'" }],
      buttonLabel: "להרשמה",
      thanks: "נרשמתם",
      phone: "03-5551234",
      whatsapp: "97235551234",
      form: true,
      imagePath: "00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002",
    });
    expect(publicLandingPageFrom({ business: "x", headline: "y", template: "weird", whatsapp: "+972" })).toMatchObject({ template: "classic", whatsapp: null, form: false, blocks: [] });
    // (1156) ב: only a path of the logo's shape is kept as the image
    for (const image of ["../etc", "https://evil.example/x.png", "org/1", 7]) expect(publicLandingPageFrom({ business: "x", headline: "y", image })?.imagePath).toBeNull();
    expect(publicLandingPageFrom({ headline: "y" })).toBeNull();
    expect(publicLandingPageFrom(null)).toBeNull();
  });

  it("the preview texts are Hebrew and name no customer", () => {
    expect(PREVIEW_TEXTS.landing.description).toMatch(/[א-ת]/);
  });
});

describe("the plan key (owner (1133) א)", () => {
  it("is off by default; the plans only gain the key with the same values", () => {
    const sql = migration("_landing_pages.sql");
    expect(sql).toContain('"landing_pages": false');
    expect(sql).toContain('"max_landing_pages": 0');
    expect(sql).not.toMatch(/"landing_pages": true/);
    expect(PLAN_VALUES.pro.features.landing_pages).toBe(false);
    expect(PLAN_VALUES.business.limits.max_landing_pages).toBe(0);
  });
});

describe("never framed, no referrer (owner (1158) ב)", () => {
  it("the page is not embeddable, and the page and its route send no referrer", async () => {
    const { isEmbeddablePublicPath, NOT_EMBEDDABLE_PUBLIC_PREFIXES } = await import("@/lib/csp");
    expect(NOT_EMBEDDABLE_PUBLIC_PREFIXES).toContain("/f/lp/");
    expect(isEmbeddablePublicPath(`/f/lp/${"a".repeat(32)}`)).toBe(false);
    const config = readFileSync("next.config.ts", "utf8");
    expect(config).toMatch(/source: "\/f\/:page\([^)]*\|lp\)\/:path\*"/);
    expect(readFileSync("src/features/landing-pages/public-server.ts", "utf8")).toContain('"Referrer-Policy": "no-referrer"');
  });
});
