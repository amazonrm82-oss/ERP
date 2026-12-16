import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { PUNCH_CARD_WHATSAPP_DRAFT_WORDING, PUNCH_CARD_WHATSAPP_DRAFTS } from "@/features/whatsapp/cloud/punch-card-drafts";
import { TEMPLATE_NAME, templateVariables } from "@/features/whatsapp/cloud/templates";

// Owner (776) ב: the two DRAFT Cloud templates equal the migration's app.punch_card_whatsapp_draft_texts()
const dir = join(process.cwd(), "supabase/migrations");
const migration = () => {
  const file = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => readFileSync(join(dir, f), "utf8").includes("create or replace function app.punch_card_whatsapp_draft_texts()"))
    .at(-1) as string;
  return readFileSync(join(dir, file), "utf8");
};

describe("punch card WhatsApp drafts (owner (776) ב)", () => {
  it("the app's texts are the migration's", () => {
    const sql = migration();
    const body = sql.slice(sql.indexOf("create or replace function app.punch_card_whatsapp_draft_texts()"));
    const values = body.slice(body.indexOf("values"), body.indexOf("$$;"));
    const rows = [...values.matchAll(/\('([^']+)', '([^']+)', '([^']+)'\)/g)].map((m) => ({ kind: m[1], name: m[2], body: m[3] }));
    expect(rows).toEqual(PUNCH_CARD_WHATSAPP_DRAFTS.map((d) => ({ ...d })));
    expect(sql).toContain(`'${PUNCH_CARD_WHATSAPP_DRAFT_WORDING}'`);
  });

  it("each is a valid Cloud template with exactly 3 variables, not starting or ending with one", () => {
    for (const d of PUNCH_CARD_WHATSAPP_DRAFTS) {
      expect(d.name).toMatch(TEMPLATE_NAME);
      expect(templateVariables(d.body)).toBe(3);
      expect(d.body.startsWith("{{")).toBe(false);
      expect(d.body.endsWith("}}")).toBe(false);
      expect(d.body).not.toMatch(/פרסומת|הנחה|מבצע/);
    }
  });
});
