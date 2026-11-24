import { paths } from "@/lib/paths";

// The platform panel's menu (src/app/admin/layout.tsx). Every page in it is open to all platform staff;
// each page decides itself what a role may change (e.g. only the platform owner edits VAT rates).
export const ADMIN_NAV = [
  { href: paths.admin, label: "מדדים" },
  { href: paths.adminOrgs, label: "ארגונים" },
  { href: paths.adminUsers, label: "משתמשים" },
  { href: paths.adminPlans, label: "חבילות" },
  // ADM-02
  { href: paths.adminBilling, label: "חיובים" },
  // ADM-01
  { href: paths.adminVat, label: 'שיעורי מע"מ' },
  { href: paths.adminSubprocessors, label: "קבלני משנה" },
  // ADM-04, ADM-05
  { href: paths.adminBanners, label: "הודעות מערכת" },
  { href: paths.adminSupport, label: "פניות תמיכה" },
  // TRU-01
  { href: paths.adminRoadmap, label: "מפת דרכים" },
  // TEMP-DOC06-PROBE: remove after DOC-06 sandbox checks are verified (the page itself is for the platform owner only)
  { href: paths.adminMorningProbe, label: "בדיקת Morning" },
  { href: paths.adminStaff, label: "צוות" },
  { href: paths.adminLog, label: "יומן" },
  { href: paths.adminDesign, label: "עיצוב" },
] as const;
