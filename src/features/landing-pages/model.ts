// CMP-06: the landing page rules the screen, the action and the public page share (the database checks them again:
// the table's checks and app.landing_page_blocks_ok, which landingBlocksProblem mirrors). Pure.

import type { LandingBlock } from "./templates";

export const MAX_NAME = 80;
export const MAX_HEADLINE = 120;
export const MAX_SUBHEADLINE = 300;
export const MAX_BLOCKS = 6;
export const MAX_BLOCK_TITLE = 80;
export const MAX_BLOCK_BODY = 1000;
export const MAX_BUTTON_LABEL = 40;
export const MAX_THANKS = 300;

// [[:cntrl:]] in PostgreSQL: C0 and DEL
const CONTROL = /[\u0000-\u001f\u007f]/;

const trimmedBody = (v: string) => v.replace(/^[ \n]+|[ \n]+$/g, "");

/** Why a list of blocks is refused (null = it passes app.landing_page_blocks_ok). */
export function landingBlocksProblem(blocks: unknown): string | null {
  if (!Array.isArray(blocks)) return "not_array";
  if (blocks.length > MAX_BLOCKS) return "too_many";
  for (const block of blocks) {
    if (!block || typeof block !== "object" || Array.isArray(block)) return "not_object";
    const b = block as Record<string, unknown>;
    if (Object.keys(b).some((k) => k !== "title" && k !== "body")) return "unknown_key";
    if (typeof b.body !== "string") return "body";
    const body = b.body;
    if ([...body].length < 1 || [...body].length > MAX_BLOCK_BODY) return "body";
    if (trimmedBody(body) !== body) return "body";
    if (CONTROL.test(body.replace(/\n/g, ""))) return "body";
    if ("title" in b) {
      if (typeof b.title !== "string") return "title";
      const title = b.title;
      if ([...title].length < 1 || [...title].length > MAX_BLOCK_TITLE || title.trim() !== title || CONTROL.test(title)) return "title";
    }
  }
  return null;
}

/** A block as the editor sends it: the title and body typed; an empty block is dropped; line breaks kept as \n. */
export function blockFromInput(title: string, body: string): LandingBlock | null {
  const cleanBody = trimmedBody(body.replace(/\r\n?/g, "\n")).replace(/[ \t]+$/gm, "");
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  if (cleanBody === "" && cleanTitle === "") return null;
  return cleanTitle === "" ? { body: cleanBody } : { title: cleanTitle, body: cleanBody };
}

/** The blocks of a page as stored (jsonb), read safely: anything that is not the closed shape is dropped. */
export function readBlocks(value: unknown): LandingBlock[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((block) => {
    if (!block || typeof block !== "object" || Array.isArray(block)) return [];
    const b = block as Record<string, unknown>;
    if (typeof b.body !== "string" || b.body === "") return [];
    return typeof b.title === "string" && b.title !== "" ? [{ title: b.title, body: b.body }] : [{ body: b.body }];
  });
}

/** Who gets the leads of the page's form (the site widget's choice). */
export type LandingRouting = "round_robin" | "owner";
