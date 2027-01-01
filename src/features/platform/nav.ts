import type { PlatformRole } from "@/lib/database.types";
import { paths } from "@/lib/paths";

// The platform panel's menu (src/app/admin/layout.tsx). Every page in it is open to all platform staff;
// each page decides itself what a role may change (e.g. only the platform owner edits VAT rates).
export const ADMIN_NAV = [
  { href: paths.admin, label: "מדדים" },
  { href: paths.adminOrgs, label: "ארגונים" },
  // TRU-05
  { href: paths.adminHealth, label: "בריאות ארגונים" },
  // OPS-11
  { href: paths.adminUsage, label: "שימוש במוצר", roles: ["support", "readonly", "finance"] },
  { href: paths.adminUsers, label: "משתמשים" },
  { href: paths.adminPlans, label: "חבילות" },
  // ADM-02
  { href: paths.adminBilling, label: "חיובים" },
  // ADM-07
  { href: paths.adminCosts, label: "עלויות", roles: ["finance"] },
  // ADM-01
  { href: paths.adminVat, label: 'שיעורי מע"מ' },
  // DEAL-12
  { href: paths.adminExchangeRates, label: "שערי מטבע" },
  { href: paths.adminSubprocessors, label: "קבלני משנה" },
  // ADM-04, ADM-05
  { href: paths.adminBanners, label: "הודעות מערכת" },
  { href: paths.adminSupport, label: "פניות תמיכה" },
  // TRU-01
  { href: paths.adminRoadmap, label: "מפת דרכים" },
  // CHN-04
  { href: paths.adminPartners, label: "שותפים" },
  // ADM-06
  { href: paths.adminTemplates, label: "תבניות" },
  { href: paths.adminRollout, label: "דגלי השקה" },
  { href: paths.adminStaff, label: "צוות" },
  { href: paths.adminLog, label: "יומן" },
  { href: paths.adminDesign, label: "עיצוב" },
] as const satisfies readonly { href: string; label: string; roles?: readonly PlatformRole[] }[];

/** The menu for one platform role: an entry with `roles` shows only to those roles and the platform owner. */
export function adminNavFor(role: PlatformRole): { href: string; label: string }[] {
  return ADMIN_NAV.filter((item) => !("roles" in item) || role === "owner" || (item.roles as readonly PlatformRole[]).includes(role));
}
