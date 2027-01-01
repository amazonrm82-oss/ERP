import { z } from "zod";

import { optionalText } from "@/lib/validation";

import { blockFromInput, HIDDEN_CHARACTERS, landingBlocksProblem, landingTextOk, MAX_BLOCKS, MAX_BUTTON_LABEL, MAX_HEADLINE, MAX_NAME, MAX_SUBHEADLINE, MAX_THANKS } from "./model";
import { LANDING_TEMPLATE_KEYS, type LandingBlock } from "./templates";

// CMP-06: a landing page's settings, as the editor sends them. The database checks the same rules again.

const uuidOrNull = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null), z.uuid({ error: "הבחירה אינה תקינה." }).nullable());
// one line: spaces folded, control characters never reach the database's check
const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim() : "");

const templateSchema = z.enum(LANDING_TEMPLATE_KEYS as [string, ...string[]], { error: "יש לבחור תבנית." });

export const newLandingPageSchema = z.object({
  name: z.preprocess(oneLine, z.string().min(1, "יש לתת שם פנימי לדף, למשל שם הקמפיין.").max(MAX_NAME, `עד ${MAX_NAME} תווים.`)),
  template: templateSchema,
});

export const landingPageSchema = z.object({
  name: z.preprocess(oneLine, z.string().min(1, "יש לתת שם פנימי לדף.").max(MAX_NAME, `עד ${MAX_NAME} תווים.`)),
  template: templateSchema,
  headline: z.preprocess(oneLine, z.string().min(1, "יש לכתוב כותרת.").max(MAX_HEADLINE, `עד ${MAX_HEADLINE} תווים.`)).refine((v) => landingTextOk(v), HIDDEN_CHARACTERS),
  subheadline: z.preprocess(oneLine, optionalText(MAX_SUBHEADLINE, `עד ${MAX_SUBHEADLINE} תווים.`)).refine((v) => landingTextOk(v), HIDDEN_CHARACTERS),
  button_label: z
    .preprocess(oneLine, z.string().min(1, "יש לכתוב מה כתוב על הכפתור.").max(MAX_BUTTON_LABEL, `עד ${MAX_BUTTON_LABEL} תווים.`))
    .refine((v) => landingTextOk(v), HIDDEN_CHARACTERS),
  thanks_text: z.preprocess(oneLine, optionalText(MAX_THANKS, `עד ${MAX_THANKS} תווים.`)).refine((v) => landingTextOk(v), HIDDEN_CHARACTERS),
  show_phone: z.boolean(),
  show_whatsapp: z.boolean(),
  show_form: z.boolean(),
  assign_mode: z.enum(["owner", "round_robin"], { error: "יש לבחור למי הולך ליד חדש." }),
  owner_id: uuidOrNull,
  team_id: uuidOrNull,
  is_active: z.boolean(),
});
export type LandingPageInput = z.infer<typeof landingPageSchema>;

/** The blocks the editor sent (fields block_title_<n> / block_body_<n>), empty ones dropped; or the reason they are refused. */
export function blocksFromForm(formData: FormData): { ok: true; blocks: LandingBlock[] } | { ok: false; message: string } {
  const blocks: LandingBlock[] = [];
  for (let i = 0; i < MAX_BLOCKS; i += 1) {
    const title = String(formData.get(`block_title_${i}`) ?? "");
    const body = String(formData.get(`block_body_${i}`) ?? "");
    const block = blockFromInput(title, body);
    if (!block) continue;
    if (block.body === "") return { ok: false, message: `בקטע ${i + 1} יש כותרת בלי טקסט. כתבו טקסט או מחקו את הכותרת.` };
    blocks.push(block);
  }
  const problem = landingBlocksProblem(blocks);
  if (problem === "hidden") return { ok: false, message: HIDDEN_CHARACTERS };
  if (problem === "title") return { ok: false, message: "כותרת של קטע היא עד 80 תווים." };
  if (problem) return { ok: false, message: "טקסט של קטע הוא עד 1,000 תווים." };
  return { ok: true, blocks };
}
