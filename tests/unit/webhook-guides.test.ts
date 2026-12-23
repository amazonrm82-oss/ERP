// CAP-13: the WordPress, Elementor and Wix connection guides name only field names the intake really maps, and every
// guide named beside a webhook's address exists. The names are read from the intake's own lists, so a change there that
// the guides do not follow fails here.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getHelpArticle } from "@/features/help/articles";
import type { HelpBlock } from "@/features/help/types";
import { ATTRIBUTION_ALIASES, ATTRIBUTION_KEYS } from "@/features/intake/attribution";
import { INTAKE_FIELDS } from "@/features/intake/fields";
import { INTAKE_CONTENT_TYPES, INTAKE_FIELD_ALIASES, INTAKE_MAX_BODY_BYTES, LAST_NAME_FIELD, WEBHOOK_GUIDES } from "@/features/intake/webhook-format";

const mapped = new Set<string>([
  ...Object.values(INTAKE_FIELD_ALIASES).flat(),
  LAST_NAME_FIELD,
  ...ATTRIBUTION_KEYS,
  ...Object.values(ATTRIBUTION_ALIASES).flat(),
]);

function texts(blocks: HelpBlock[]): string[] {
  return blocks.flatMap((b) => ("p" in b ? [b.p] : "h" in b ? [b.h] : "note" in b ? [b.note] : "steps" in b ? b.steps : b.list));
}

/** Bold words written as a field name (lower-case Latin, digits and "_"). */
function namedFields(text: string): string[] {
  return [...text.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]).filter((w) => /^[a-z][a-z0-9_]*$/.test(w));
}

describe("CAP-13 webhook connection guides", () => {
  it("every guide is a draft article inside the app", () => {
    for (const guide of WEBHOOK_GUIDES) {
      const article = getHelpArticle(guide.slug, { drafts: true });
      expect(article, guide.slug).not.toBeNull();
      expect(article?.category).toBe("intake");
      // drafts stay out of the public center until the owner rewrites them
      expect(getHelpArticle(guide.slug)).toBeNull();
    }
  });

  for (const guide of WEBHOOK_GUIDES) {
    it(`${guide.label}: names only fields the intake maps, and the main ones`, () => {
      const article = getHelpArticle(guide.slug, { drafts: true });
      const all = texts(article!.body);
      const named = all.flatMap(namedFields);
      for (const name of named) expect(mapped.has(name), `${guide.slug}: "${name}" is not a field the intake maps`).toBe(true);
      // every built-in lead field is named under at least one of its names
      for (const field of INTAKE_FIELDS) {
        expect(INTAKE_FIELD_ALIASES[field].some((alias) => named.includes(alias)), `${guide.slug}: ${field}`).toBe(true);
      }
      // the limit the guide states is the intake's
      const joined = all.join(" ");
      expect(joined).toContain(`${INTAKE_MAX_BODY_BYTES / 1024}KB`);
    });
  }

  it("the intake reads JSON and form bodies, as the guides say", () => {
    expect(INTAKE_CONTENT_TYPES).toContain("application/json");
    expect(INTAKE_CONTENT_TYPES).toContain("application/x-www-form-urlencoded");
    const server = readFileSync(join(process.cwd(), "src/features/intake/server.ts"), "utf8");
    for (const type of INTAKE_CONTENT_TYPES) expect(server).toContain(`"${type}"`);
    // the server uses the shared lists, not a copy of its own
    expect(server).toContain("INTAKE_FIELD_ALIASES");
    expect(server).toContain("INTAKE_MAX_BODY_BYTES");
  });

  it("the webhook screen links each guide", () => {
    const page = readFileSync(join(process.cwd(), "src/app/o/[orgId]/settings/intake/[formId]/page.tsx"), "utf8");
    expect(page).toContain("WEBHOOK_GUIDES.map");
    expect(page).toContain("paths.orgHelpArticle(orgId, guide.slug)");
  });
});
