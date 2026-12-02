// ADM-06: the platform panel's view of the managed industry templates, automation templates and rollout flags.
// Pure parsing and wording; the queries are in templates-queries.ts, the actions in templates-actions.ts.

import { z } from "zod";

const json = z.unknown();

// version: the published one businesses get (null: only drafts so far); latest: the newest saved (a draft when newer)
const industryRow = z.object({
  key: z.string(),
  kind: z.enum(["template", "kit"]),
  title: z.string().nullable(),
  version: z.number().int().nullable(),
  latest: z.number().int(),
  hidden: z.boolean(),
  updated_at: z.string(),
  businesses: z.number().int(),
});
const automationRow = z.object({
  key: z.string(),
  title: z.string(),
  version: z.number().int().nullable(),
  latest: z.number().int(),
  hidden: z.boolean(),
  updated_at: z.string(),
});

export type IndustryTemplateRow = z.infer<typeof industryRow>;
export type AutomationTemplateRow = z.infer<typeof automationRow>;
export type TemplateLists = { industry: IndustryTemplateRow[]; automation: AutomationTemplateRow[] };

export function parseTemplateLists(data: unknown): TemplateLists {
  const parsed = z.object({ industry: z.array(industryRow), automation: z.array(automationRow) }).safeParse(data);
  return parsed.success ? parsed.data : { industry: [], automation: [] };
}

const industryVersion = z.object({
  version: z.number().int(),
  body: json,
  products: json,
  note: z.string().nullable(),
  created_at: z.string(),
  published_at: z.string().nullable(),
});
const industryDetail = z.object({
  key: z.string(),
  kind: z.enum(["template", "kit"]),
  hidden: z.boolean(),
  versions: z.array(industryVersion),
  applied: z.array(z.object({ version: z.number().int().nullable(), businesses: z.number().int() })),
});
export type IndustryTemplateDetail = z.infer<typeof industryDetail>;

export function parseIndustryTemplateDetail(data: unknown): IndustryTemplateDetail | null {
  const parsed = industryDetail.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const automationVersion = z.object({
  version: z.number().int(),
  title: z.string(),
  description: z.string(),
  missing: z.string().nullable(),
  rule: json,
  note: z.string().nullable(),
  created_at: z.string(),
  published_at: z.string().nullable(),
});
export type AutomationTemplateVersion = z.infer<typeof automationVersion>;

export function parseAutomationTemplateVersion(data: unknown): AutomationTemplateVersion | null {
  const parsed = automationVersion.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const automationDetail = z.object({ key: z.string(), hidden: z.boolean(), versions: z.array(automationVersion) });
export type AutomationTemplateDetail = z.infer<typeof automationDetail>;

export function parseAutomationTemplateDetail(data: unknown): AutomationTemplateDetail | null {
  const parsed = automationDetail.safeParse(data);
  return parsed.success ? parsed.data : null;
}

const orgRef = z.object({ id: z.string(), name: z.string() });
const flagRow = z.object({
  key: z.string(),
  description: z.string(),
  percent: z.number().int(),
  enabled: z.boolean(),
  allow: z.array(orgRef),
  deny: z.array(orgRef),
  on_count: z.number().int(),
  updated_at: z.string(),
});
export type RolloutFlag = z.infer<typeof flagRow>;
export type RolloutList = { businesses: number; flags: RolloutFlag[] };

export function parseRolloutList(data: unknown): RolloutList {
  const parsed = z.object({ businesses: z.number().int(), flags: z.array(flagRow) }).safeParse(data);
  return parsed.success ? parsed.data : { businesses: 0, flags: [] };
}

export const TEMPLATE_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
export const ROLLOUT_KEY_PATTERN = /^[a-z][a-z0-9_]{1,59}$/;

export const KIND_LABELS = { template: "תבנית ענף", kit: "ערכת ענף" } as const;

// the part of a template the database refused (hint platform_template:<part>)
export const TEMPLATE_PROBLEM_TEXT: Record<string, string> = {
  key: "המפתח צריך להתחיל באות אנגלית קטנה, ולהכיל רק אותיות אנגליות קטנות, ספרות וקו תחתון (2 עד 40 תווים).",
  kind: "אי אפשר לשנות סוג של תבנית קיימת.",
  note: "ההערה ארוכה מדי (עד 300 תווים).",
  max: "הגעתם למספר התבניות המרבי (200).",
  body: "מבנה התבנית אינו תקין.",
  title: 'הכותרת חסרה או ארוכה מ-80 תווים, או שהשדה "industry" אינו זהה למפתח.',
  pipeline: "תהליך המכירה אינו תקין: שם, 1 עד 20 שלבים, לפחות שלב פתוח אחד, לכל היותר שלב זכייה ושלב הפסד, ושמות שונים.",
  stages: "השלבים אינם תקינים.",
  statuses: "הסטטוסים אינם תקינים: עד 20 שמות, כל אחד עד 60 תווים.",
  sources: "המקורות אינם תקינים: עד 20 שמות, כל אחד עד 60 תווים.",
  fields: "השדות אינם תקינים: עד 30, סוג מהרשימה, מפתח באנגלית שאינו חוזר, ואפשרויות רק לשדה בחירה.",
  automations: "האוטומציות אינן תקינות: עד 10, מפעיל ופעולות מהרשימה שהתבניות תומכות בה.",
  products: "המוצרים אינם תקינים.",
  meeting_types: "סוגי הפגישות אינם תקינים.",
  message_templates: "תבניות ההודעה אינן תקינות: שיווקיות בלבד, שדות מהרשימה, נושא רק לאימייל.",
  whatsapp_templates: "תבניות הוואטסאפ אינן תקינות.",
  form: "הטופס אינו תקין.",
  views: "התצוגות השמורות אינן תקינות.",
  description: "התיאור חסר או ארוך מ-600 תווים.",
  missing: 'הטקסט "מה חסר" ארוך מ-300 תווים.',
  rule: "הכלל אינו תקין, או שיש בו מקום למילוי שאינו מהרשימה.",
  converted: "הכלל אינו עובר את בדיקות מנוע האוטומציות.",
  frozen: "גרסה שמורה אינה משתנה.",
  older: "כבר פורסמה גרסה חדשה יותר. אפשר לשחזר את הגרסה הזו כטיוטה חדשה ולפרסם אותה.",
};

export const ROLLOUT_PROBLEM_TEXT: Record<string, string> = {
  key: "המפתח צריך להתחיל באות אנגלית קטנה, ולהכיל רק אותיות אנגליות קטנות, ספרות וקו תחתון (2 עד 60 תווים).",
  description: "יש לכתוב תיאור של עד 300 תווים.",
  percent: "האחוז צריך להיות מספר שלם בין 0 ל-100.",
  list_max: "עד 500 עסקים בכל רשימה.",
  both_lists: "עסק לא יכול להיות גם ברשימת ההכללה וגם ברשימת ההחרגה.",
  unknown_org: "באחת הרשימות יש מזהה של עסק שלא קיים.",
  max: "הגעתם למספר הדגלים המרבי (200).",
};

/** The Hebrew message for a refused save (22023 with hint <prefix>:<part>; 42501 = no right). */
export function platformSaveError(error: { code?: string; hint?: string | null }, texts: Record<string, string>): string {
  if (error.code === "42501") return "אין לכם הרשאה לפעולה הזו, או שהאימות הדו-שלבי פג. התחברו מחדש ונסו שוב.";
  if (error.code === "P0002") return "לא נמצא.";
  const part = (error.hint ?? "").split(":")[1];
  if (part && texts[part]) return texts[part];
  return "השמירה נכשלה. נסו שוב.";
}

/** A business id list typed one per line (or separated by commas or spaces). */
export function parseIdList(text: string): { ids: string[]; bad: boolean } {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return { ids: [...new Set(parts.filter((p) => uuid.test(p)).map((p) => p.toLowerCase()))], bad: parts.some((p) => !uuid.test(p)) };
}

/** Pretty JSON for the editor. */
export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** ADM-06 (616) ב: the state of one version, for the version list. */
export function versionState(version: { version: number; published_at: string | null }, published: number | null): "current" | "draft" | "earlier" {
  if (published !== null && version.version === published) return "current";
  if (version.published_at === null && (published === null || version.version > published)) return "draft";
  return "earlier";
}

/** The highest published version of a list of versions (null: none). */
export function publishedVersion(versions: Array<{ version: number; published_at: string | null }>): number | null {
  const published = versions.filter((v) => v.published_at !== null).map((v) => v.version);
  return published.length > 0 ? Math.max(...published) : null;
}
