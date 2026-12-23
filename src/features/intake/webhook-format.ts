// CAP-13: what an incoming lead webhook (POST /api/in/<token>) accepts, in one pure place, so the intake (server.ts) and
// the connection guides (docs/help/articles/webhook-*.md, tested by tests/unit/webhook-guides.test.ts) cannot drift apart.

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
