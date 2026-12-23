// ADM-06: the ready-made rules of the automations page as the platform keeps them (app.automation_template_versions),
// read through public.automation_templates_current(). A rule is kept in the builder's form with two placeholders only,
// filled here from the business's own lists before the person's ordinary save path checks everything again:
//   trigger_to = { "status_name": "<name>" }          the business's lead status of exactly that name
//   a create_deal step's pipeline_id = { "pipeline": "first_open" }   the first sales process with an open stage
// Version 1 of every template is the code's TEMPLATES (templates.ts); tests/db/443 compares them.

import { z } from "zod";

import type { Lookups } from "./queries";

export type StoredAutomationTemplate = {
  key: string;
  version: number;
  title: string;
  description: string;
  // shown when a placeholder cannot be filled (null: the default status text)
  missing: string | null;
  rule: Record<string, unknown>;
};

const rowSchema = z.object({
  key: z.string().min(1),
  version: z.number().int(),
  title: z.string().min(1),
  description: z.string().min(1),
  missing: z.string().nullable(),
  rule: z.record(z.string(), z.unknown()),
});

export function parseStoredAutomationTemplates(data: unknown): StoredAutomationTemplate[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((row) => {
    const parsed = rowSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

export const DEFAULT_MISSING_TEXT = 'התבנית צריכה סטטוס שלא קיים אצלכם (למשל "לא ענה"). אפשר לבנות אוטומציה דומה בעצמכם.';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The status names a stored rule's placeholders ask for. */
export function placeholderStatusNames(rule: Record<string, unknown>): string[] {
  const to = rule.trigger_to;
  return isObject(to) && typeof to.status_name === "string" ? [to.status_name] : [];
}

/**
 * The stored rule with its placeholders filled from the business's lists, or null when one cannot be filled. Anything
 * else is left as it is: the builder's schema and toDbRule judge it like any rule a person sends.
 */
export function resolveTemplateRule(rule: Record<string, unknown>, lookups: Pick<Lookups, "statuses" | "pipelines">): Record<string, unknown> | null {
  const out: Record<string, unknown> = { ...rule };
  const to = rule.trigger_to;
  if (isObject(to)) {
    if (typeof to.status_name !== "string") return null;
    const status = lookups.statuses.find((s) => s.name === to.status_name);
    if (!status) return null;
    out.trigger_to = status.id;
  }
  if (Array.isArray(rule.actions)) {
    const actions: unknown[] = [];
    for (const action of rule.actions) {
      if (isObject(action) && isObject(action.pipeline_id)) {
        if (action.type !== "create_deal" || action.pipeline_id.pipeline !== "first_open") return null;
        const pipeline = lookups.pipelines.find((p) => p.stages.some((s) => s.kind === "open"));
        if (!pipeline) return null;
        actions.push({ ...action, pipeline_id: pipeline.id });
      } else {
        actions.push(action);
      }
    }
    out.actions = actions;
  }
  return out;
}

/**
 * A sample business for checking a template the platform saves: every placeholder can be filled, every plan
 * capability is on, and nothing else exists, so a template that names any other id of a business is refused.
 */
export function sampleLookups(rule: Record<string, unknown>): Lookups {
  return {
    statuses: placeholderStatusNames(rule).map((name, i) => ({ id: `00000000-0000-4000-8000-00000000000${i + 1}`, name, kind: "open" })),
    sources: [],
    tags: [],
    pipelines: [
      {
        id: "00000000-0000-4000-8000-0000000000a1",
        name: "מכירות",
        stages: [{ id: "00000000-0000-4000-8000-0000000000b1", name: "חדש", kind: "open" }],
      },
    ],
    members: [],
    teams: [],
    reasons: [],
    fields: {},
    payments: true,
    quotes: true,
    payment_links: true,
    recurring_billing: true,
    recurring_auto_charge: true,
    sms: true,
    canRecordPayments: true,
    documents: true,
    quoteTemplates: [],
    forms: [],
    smsTemplates: [],
    emailTemplates: [],
    automationFlows: true,
    automations: [],
  };
}
