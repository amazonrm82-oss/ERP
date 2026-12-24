// CAP-13: what an incoming lead webhook (POST /api/in/<token>) accepts, in one pure place, so the intake (server.ts) and
// the connection guides (docs/help/articles/webhook-*.md, tested by tests/unit/webhook-guides.test.ts) cannot drift apart.

import { ATTRIBUTION_ALIASES, ATTRIBUTION_KEYS, safeText } from "./attribution";
import type { IntakeField } from "./fields";

/** What other systems call the lead fields (Zapier, Make, WordPress plugins, Elementor, Wix...). The first name found wins. */
export const INTAKE_FIELD_ALIASES: Record<IntakeField, readonly string[]> = {
  full_name: ["full_name", "fullName", "name", "שם", "first_name"],
  phone: ["phone", "phone_number", "tel", "mobile", "טלפון"],
  email: ["email", "email_address", "mail", "אימייל"],
  company_name: ["company_name", "company", "business", "חברה"],
  message: ["message", "notes", "comments", "text", "הודעה"],
};

/** Joined to first_name when the name came from first_name. */
export const LAST_NAME_FIELD = "last_name";

/** FXS-02: a form post is a few fields; bigger bodies are refused before the database. */
export const INTAKE_MAX_BODY_BYTES = 32 * 1024;

/** The body types the intake reads; anything else is refused as unreadable. */
export const INTAKE_CONTENT_TYPES = ["application/json", "application/x-www-form-urlencoded", "multipart/form-data"] as const;

/** The connection guides shown beside a webhook's address (help articles, in-app center). */
export const WEBHOOK_GUIDES = [
  { slug: "webhook-wordpress", label: "WordPress" },
  { slug: "webhook-elementor", label: "Elementor" },
  { slug: "webhook-wix", label: "Wix" },
] as const;

/**
 * CAP-13 / owner (819) ב: the body fields a webhook sends beside the lead fields, handed to intake_submit as 'custom'
 * by the name the sender used. The database (app.intake_webhook_custom) maps a name to an active lead field by
 * `cf:<key>` / `cf_<key>` or by the field's label, judges the value by a regular form's rules, never takes a sensitive
 * field or a type a public form never shows, and lists in the lead's message ("שדות שלא נקלטו") what no field took.
 */
export const WEBHOOK_MAX_CUSTOM_INPUTS = 60;
export const WEBHOOK_MAX_CUSTOM_ITEMS = 50;
export const WEBHOOK_MAX_CUSTOM_NAME = 100;
export const WEBHOOK_MAX_CUSTOM_TEXT = 5000;

/** The names the intake already reads as lead fields or campaign parameters (never sent again as custom). */
export const WEBHOOK_READ_NAMES: ReadonlySet<string> = new Set<string>([
  ...Object.values(INTAKE_FIELD_ALIASES).flat(),
  LAST_NAME_FIELD,
  ...ATTRIBUTION_KEYS,
  ...Object.values(ATTRIBUTION_ALIASES).flatMap((names) => names ?? []),
]);

export type WebhookCustomValue = string | number | boolean | string[];

function customValue(value: unknown): string | number | boolean | null {
  if (typeof value === "string") {
    const text = safeText(value, WEBHOOK_MAX_CUSTOM_TEXT);
    return text === "" ? null : text;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  return null;
}

/** Every other field of the body, by the sender's name: at most 60, text cut to 5,000, lists to 50 items. */
export function webhookCustomInputs(body: Record<string, unknown>): Record<string, WebhookCustomValue> {
  const out: Record<string, WebhookCustomValue> = {};
  let count = 0;
  for (const [rawName, value] of Object.entries(body)) {
    if (count >= WEBHOOK_MAX_CUSTOM_INPUTS) break;
    const name = safeText(rawName, WEBHOOK_MAX_CUSTOM_NAME).replace(/[\r\n\t]+/g, " ").trim();
    if (name === "" || WEBHOOK_READ_NAMES.has(name) || WEBHOOK_READ_NAMES.has(rawName) || name in out) continue;
    if (Array.isArray(value)) {
      const items = value
        .slice(0, WEBHOOK_MAX_CUSTOM_ITEMS)
        .map(customValue)
        .filter((item): item is string | number | boolean => item !== null)
        .map(String);
      if (items.length === 0) continue;
      out[name] = items;
    } else {
      const one = customValue(value);
      if (one === null) continue;
      out[name] = one;
    }
    count += 1;
  }
  return out;
}
