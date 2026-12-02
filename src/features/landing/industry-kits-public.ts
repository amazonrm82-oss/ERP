// ADM-06, owner (618) ב and (620) א: the industry pages read the kits the platform PUBLISHED (not hidden), through
// public.industry_kits_public() (service key only, the subprocessors page's pattern; see industries-public-server.ts).
// The function answers only what the pages show: names, kinds, the meeting types' length and format, the punch cards'
// entries and validity, the field labels, the form's title. No prices, message bodies, notes or who saved. This module
// parses that answer and rebuilds the kit's shape (IndustryKit) for kitSetup()/industryPage(); the parts the function does
// not send are left empty, because no page shows them.

import { z } from "zod";

import type { IndustryKit } from "@/features/industry-templates/kits";

export const INDUSTRY_KITS_CACHE_TAG = "industry-kits-public";

const text = z.string().min(1);
const whole = z.number().int();

const kitSchema = z.object({
  key: text,
  title: text,
  pipeline: z.object({ name: text, stages: z.array(z.object({ name: text, kind: z.enum(["open", "won", "lost"]) })) }).nullable(),
  statuses: z.array(z.string()),
  sources: z.array(z.string()),
  fields: z.array(
    z.object({
      object_type: z.enum(["lead", "contact", "company", "deal"]),
      key: text,
      label: text,
      field_type: z.enum(["text", "number", "currency", "percent", "select", "multi_select", "checkbox", "date", "url"]),
    }),
  ),
  automations: z.array(z.object({ name: text })),
  products: z.array(
    z.object({
      name: text,
      kind: z.enum(["product", "service", "punch_card"]),
      punch: z.object({ entries: whole, validity_count: whole, validity_unit: z.enum(["days", "months"]) }).nullable(),
    }),
  ),
  meeting_types: z.array(z.object({ name: text, duration_minutes: whole, meeting_format: z.enum(["in_person", "phone", "video", "other"]) })),
  message_templates: z.array(z.object({ name: text, channel: z.enum(["email", "sms", "whatsapp"]) })),
  whatsapp_templates: z.array(z.object({ name: text })),
  form: z.object({ title: text }),
  views: z.array(z.object({ name: text })),
});

type PublicKit = z.infer<typeof kitSchema>;

/** The kit's shape from the public answer: what the pages show, and empty values for what they never show. */
function toIndustryKit(k: PublicKit): IndustryKit {
  return {
    template: {
      industry: k.key,
      title: k.title,
      pipeline: k.pipeline ? { name: k.pipeline.name, stages: k.pipeline.stages.map((s) => ({ name: s.name, kind: s.kind, probability: 0, rot_days: null })) } : null,
      statuses: k.statuses,
      sources: k.sources,
      fields: k.fields.map((f) => ({ ...f, options: [] })),
      automations: k.automations.map((a, i) => ({ key: `a${i}`, name: a.name, entity_type: "lead", trigger_type: "created", trigger_config: {}, actions: [] })),
    },
    products: k.products.map((p) => ({
      name: p.name,
      kind: p.kind,
      price_agorot: 0,
      billing: "one_time",
      punch: p.punch ? { ...p.punch, meeting_type: null } : null,
    })),
    meeting_types: k.meeting_types.map((m) => ({ ...m, buffer_before_minutes: 0, buffer_after_minutes: 0, color: "neutral", product: null })),
    message_templates: k.message_templates.map((m) => ({ name: m.name, channel: m.channel, message_type: "marketing", subject: null, body: "" })),
    whatsapp_templates: k.whatsapp_templates.map((w) => ({ name: w.name, body: "" })),
    form: { name: k.form.title, title: k.form.title, intro: "", submit_label: "", success_message: "", fields: [] },
    views: k.views.map((v) => ({ object_type: "lead", name: v.name, status: "" })),
  };
}

/** The key of an answer's entry for a log line: a template key's shape, else "unknown" (never anything else of it). */
export function droppedKitKey(row: unknown): string {
  const key = typeof row === "object" && row !== null ? (row as { key?: unknown }).key : undefined;
  return typeof key === "string" && /^[a-z][a-z0-9_]{1,39}$/.test(key) ? key : "unknown";
}

/**
 * The published kits by key, or throws (a refusal or an answer of another shape is a failed read). `onDrop` is told the key of
 * each entry the pages cannot read (left out; its page shows the code's kit).
 */
export function publicKitsOrThrow(data: unknown, onDrop: (key: string) => void = () => undefined): Record<string, IndustryKit> {
  const parsed = z.object({ kits: z.array(z.unknown()) }).safeParse(data);
  if (!parsed.success) throw new Error("industry_kits_public: refused or unexpected answer");
  const kits: Record<string, IndustryKit> = {};
  for (const row of parsed.data.kits) {
    const kit = kitSchema.safeParse(row);
    // an entry the pages cannot read is left out (the page then shows the code's copy)
    if (kit.success) kits[kit.data.key] = toIndustryKit(kit.data);
    else onDrop(droppedKitKey(row));
  }
  return kits;
}

/** One log line for a failed read: our own short reason only (codes, never a key, a URL or a body). */
export function kitsReadFailureLine(error: unknown): string {
  const reason = error instanceof Error ? error.message.replace(/[^\w :.-]/g, "").slice(0, 120) : "unknown";
  return `industry kits public read failed, showing the code's kits: ${reason}`;
}

/**
 * What public.industry_kits_public() answers for a kit: the mirror of its projection (tests/db/445 compares the two on the
 * code's kits, and tests/unit/industry-kits-public checks that a page built from it equals the page built from the kit).
 */
export function publicKitOf(kit: IndustryKit): unknown {
  const t = kit.template;
  return {
    key: t.industry,
    title: t.title,
    pipeline: t.pipeline ? { name: t.pipeline.name, stages: t.pipeline.stages.map((s) => ({ name: s.name, kind: s.kind })) } : null,
    statuses: t.statuses,
    sources: t.sources,
    fields: t.fields.map((f) => ({ object_type: f.object_type, key: f.key, label: f.label, field_type: f.field_type })),
    automations: t.automations.map((a) => ({ name: a.name })),
    products: kit.products.map((p) => ({
      name: p.name,
      kind: p.kind,
      punch: p.punch ? { entries: p.punch.entries, validity_count: p.punch.validity_count, validity_unit: p.punch.validity_unit } : null,
    })),
    meeting_types: kit.meeting_types.map((m) => ({ name: m.name, duration_minutes: m.duration_minutes, meeting_format: m.meeting_format })),
    message_templates: kit.message_templates.map((m) => ({ name: m.name, channel: m.channel })),
    whatsapp_templates: kit.whatsapp_templates.map((w) => ({ name: w.name })),
    form: { title: kit.form.title },
    views: kit.views.map((v) => ({ name: v.name })),
  };
}
