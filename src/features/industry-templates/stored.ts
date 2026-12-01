// ADM-06: the industry templates and kits as the platform keeps them (app.industry_template_versions): the current
// version of every key, read through public.industry_templates_current() and checked here before a screen uses it.
// The database refuses a version that breaks the rules of the tables it lands in (app.industry_template_problem); these
// schemas only make sure the screens read the shapes they expect, and skip an entry that does not fit.

import { z } from "zod";

import type { IndustryKit } from "./kits";
import type { IndustryTemplate, TemplateProduct } from "./templates";

const text = z.string().min(1);
const whole = z.number().int();

const stageSchema = z.object({
  name: text,
  kind: z.enum(["open", "won", "lost"]),
  probability: whole,
  rot_days: whole.nullable(),
});

const fieldSchema = z.object({
  object_type: z.enum(["lead", "contact", "company", "deal"]),
  key: text,
  label: text,
  field_type: z.enum(["text", "number", "currency", "percent", "select", "multi_select", "checkbox", "date", "url"]),
  options: z.array(z.string()),
  privacy_class: z.enum(["personal", "sensitive"]).nullish(),
});

const automationActionSchema = z.union([
  z.object({
    type: z.literal("create_task"),
    title: text,
    task_type: z.enum(["todo", "call", "meeting", "follow_up"]),
    assign: z.literal("owner"),
    due_in_minutes: whole.optional(),
    due_in_days: whole.optional(),
  }),
  z.object({ type: z.literal("notify"), to: z.enum(["owner", "admins"]), title: text }),
]);

// the same lists as app.industry_template_part_problem (tests/unit/platform-templates.test.ts reads the migration)
export const TEMPLATE_AUTOMATION_ENTITIES = ["lead", "contact", "deal"] as const;
export const TEMPLATE_AUTOMATION_TRIGGERS = ["created", "deal_won", "stuck_in_stage", "no_activity"] as const;

const automationSchema = z.object({
  key: text,
  name: text,
  entity_type: z.enum(TEMPLATE_AUTOMATION_ENTITIES),
  trigger_type: z.enum(TEMPLATE_AUTOMATION_TRIGGERS),
  trigger_config: z.record(z.string(), z.number()),
  actions: z.array(automationActionSchema),
});

export const templateBodySchema = z.object({
  industry: text,
  title: text,
  pipeline: z.object({ name: text, stages: z.array(stageSchema) }).nullable(),
  statuses: z.array(z.string()),
  sources: z.array(z.string()),
  fields: z.array(fieldSchema),
  automations: z.array(automationSchema),
});

const templateProductSchema = z.object({
  name: text,
  kind: z.enum(["product", "service"]),
  price_agorot: whole,
  billing: z.enum(["one_time", "monthly"]),
});

const kitProductSchema = z.object({
  name: text,
  kind: z.enum(["product", "service", "punch_card"]),
  price_agorot: whole,
  billing: z.enum(["one_time", "monthly"]),
  punch: z
    .object({ entries: whole, validity_count: whole, validity_unit: z.enum(["days", "months"]), meeting_type: z.string().nullable() })
    .nullable(),
});

export const kitBodySchema = z.object({
  template: templateBodySchema,
  products: z.array(kitProductSchema),
  meeting_types: z.array(
    z.object({
      name: text,
      duration_minutes: whole,
      meeting_format: z.enum(["in_person", "phone", "video", "other"]),
      buffer_before_minutes: whole,
      buffer_after_minutes: whole,
      color: z.enum(["accent", "success", "warning", "danger", "neutral"]),
      product: z.string().nullable(),
    }),
  ),
  message_templates: z.array(
    z.object({ name: text, channel: z.enum(["email", "sms", "whatsapp"]), message_type: z.literal("marketing"), subject: z.string().nullable(), body: text }),
  ),
  whatsapp_templates: z.array(z.object({ name: text, body: text })),
  form: z.object({
    name: text,
    title: text,
    intro: z.string(),
    submit_label: z.string(),
    success_message: z.string(),
    fields: z.array(z.object({ key: text, required: z.boolean() })),
  }),
  views: z.array(z.object({ object_type: z.literal("lead"), name: text, status: text })),
});

const rowSchema = z.object({
  key: text,
  kind: z.enum(["template", "kit"]),
  version: whole,
  body: z.unknown(),
  products: z.unknown(),
});

export type StoredTemplate = {
  key: string;
  kind: "template" | "kit";
  version: number;
  title: string;
  template: IndustryTemplate;
  // an FLD-05 template's sample products ([] for a kit: its products are in `kit`)
  products: TemplateProduct[];
  kit: IndustryKit | null;
};

/** One row of industry_templates_current(), or null when it does not fit the shapes the screens use. */
export function parseStoredTemplate(row: unknown): StoredTemplate | null {
  const parsed = rowSchema.safeParse(row);
  if (!parsed.success) return null;
  const { key, kind, version, body, products } = parsed.data;
  if (kind === "kit") {
    const kit = kitBodySchema.safeParse(body);
    if (!kit.success || kit.data.template.industry !== key) return null;
    const value = kit.data as IndustryKit;
    return { key, kind, version, title: value.template.title, template: value.template, products: [], kit: value };
  }
  const template = templateBodySchema.safeParse(body);
  const list = z.array(templateProductSchema).nullable().safeParse(products ?? null);
  if (!template.success || !list.success || template.data.industry !== key) return null;
  const value = template.data as IndustryTemplate;
  return { key, kind, version, title: value.title, template: value, products: list.data ?? [], kit: null };
}

/** The list industry_templates_current() answered, the entries that fit, in its order (kits first). */
export function parseStoredTemplates(data: unknown): StoredTemplate[] {
  if (!Array.isArray(data)) return [];
  return data.map(parseStoredTemplate).filter((t): t is StoredTemplate => t !== null);
}
