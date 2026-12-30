import { getHelpArticle } from "@/features/help/articles";
import { paths } from "@/lib/paths";

import type { Feature } from "./catalog";

// Issue 31 (3.1, owner (1093) א): the capabilities page in six groups, names and assignment exactly as the brief. The cards and
// their texts are the catalog's (catalog.ts), unchanged; only their order and grouping come from here.

export type FeatureGroup = { id: string; title: string; keys: readonly string[] };

export const FEATURE_GROUPS: readonly FeatureGroup[] = [
  { id: "leads-intake", title: "לידים וקליטה", keys: ["leads", "forms", "presence", "import", "referral_links"] },
  { id: "sales", title: "מכירה", keys: ["contacts", "deals", "quotes", "orders", "signatures", "goals"] },
  { id: "money", title: "כסף", keys: ["payments", "money", "punch_cards"] },
  { id: "booking-service", title: "תורים ושירות", keys: ["booking", "booking_waitlist", "calendar", "group_classes", "tickets", "customer_portal", "nps_surveys"] },
  {
    id: "daily-team",
    title: "עבודה יומיומית וצוות",
    keys: ["tasks", "automations", "reports", "custom_reports", "projects", "files", "search", "mobile", "teams"],
  },
  { id: "security-connections", title: "אבטחה וחיבורים", keys: ["security", "api"] },
];

/** The help center's guide for a capability, only where a published one exists (drafts are never linked; no new guide). */
export const FEATURE_HELP_SLUGS: Readonly<Record<string, string>> = {
  leads: "leads",
  forms: "lead-forms",
  import: "import",
  contacts: "contacts-companies",
  deals: "deals",
  quotes: "quotes",
  orders: "orders",
  payments: "money",
  calendar: "calendar",
  tickets: "tickets",
  tasks: "tasks",
  automations: "automations",
  reports: "reports",
  projects: "projects",
  files: "files",
  search: "search",
  mobile: "install-app",
  teams: "teams",
  security: "two-step",
};

/** The capability's public guide, or null (no guide, or the guide is still a draft). */
export function featureHelpHref(key: string): string | null {
  const slug = FEATURE_HELP_SLUGS[key];
  return slug && getHelpArticle(slug) ? paths.helpArticle(slug) : null;
}

/** The groups with the cards this page shows (a capability left out of `features` is left out here too; an empty group goes). */
export function groupedFeatures(features: readonly Feature[]): Array<FeatureGroup & { features: Feature[] }> {
  const byKey = new Map(features.map((f) => [f.key, f]));
  return FEATURE_GROUPS.map((group) => ({ ...group, features: group.keys.flatMap((key) => byKey.get(key) ?? []) })).filter((g) => g.features.length > 0);
}
