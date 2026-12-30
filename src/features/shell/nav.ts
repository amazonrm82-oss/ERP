import type { ComponentType, SVGProps } from "react";

import {
  BoardIcon,
  BoltIcon,
  BuildingIcon,
  CalendarIcon,
  CameraIcon,
  ChartIcon,
  ChatIcon,
  CheckIcon,
  CheckSquareIcon,
  FormIcon,
  HomeIcon,
  InboxIcon,
  OrderIcon,
  PhoneIcon,
  QuoteIcon,
  SettingsIcon,
  TagIcon,
  UsersIcon,
} from "@/components/ui/icons";
import { approvalsPath } from "@/features/approvals/paths";
import { calendarPath } from "@/features/calendar/range";
import { inboxPath } from "@/features/inbox/paths";
import { expensesPath } from "@/features/expenses/paths";
import { DEFAULT_MODULES, type OrgModules } from "@/features/modules/modules";
import { ordersPath } from "@/features/orders/paths";
import { productsPath } from "@/features/products/paths";
import { quickSalePath } from "@/features/quick-sale/paths";
import { quotesPath } from "@/features/quotes/paths";
import { DEFAULT_TERMS, type OrgTerms, waitingPlural } from "@/features/terminology/terms";
import { paths } from "@/lib/paths";

export type NavItem = {
  key: string;
  label: string;
  href: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  // matches the exact path only (the home item), not everything below it
  exact?: boolean;
  // one of the four destinations of the phone bottom bar; the rest are under "עוד"
  mobile: boolean;
  // paths below `href` that belong to another entry, so this one does not light up there
  except?: string[];
  // issue #30 (owner (1074) ג): the computer sidebar's group; the phone bottom bar ignores it
  group: NavGroup;
};

/** Issue #30 (owner (1074) ג, (1075) א): the computer sidebar shows the entries in three groups, in this order. */
export type NavGroup = "daily" | "sales" | "admin";

export const NAV_GROUPS: ReadonlyArray<{ key: NavGroup; label: string }> = [
  { key: "daily", label: "יומיומי" },
  { key: "sales", label: "מכירות" },
  { key: "admin", label: "ניהול" },
];

const DAILY_KEYS = new Set(["home", "leads", "waiting", "inbox", "tasks", "calendar"]);
const SALES_KEYS = new Set(["contacts", "companies", "deals", "quotes", "approvals", "products", "orders"]);

/** The group of a menu entry: every entry not named here (expenses, reports, settings, any new one) is "ניהול". */
export function navGroup(key: string): NavGroup {
  if (DAILY_KEYS.has(key)) return "daily";
  if (SALES_KEYS.has(key)) return "sales";
  return "admin";
}

/**
 * FLD-10: leads, contacts and deals carry the business's own words (today's words by default).
 * LEAD-08: a switched-off module is left out; with leads off, contacts take their place in the phone bottom bar.
 */
export function navItems(
  orgId: string,
  terms: OrgTerms = DEFAULT_TERMS,
  modules: OrgModules = DEFAULT_MODULES,
  // SPD-01 (owner (190) ב, menu decision of 10 November 2026): only who writes in the business takes a lead, so the waiting leads leave the menu of anyone who cannot write (a viewer, a support session, a read-only business)
  // APR-02 (owner (571) ב): "אישורים" for owners, admins and managers
  options: { viewer?: boolean; approvals?: boolean } = {},
): NavItem[] {
  const items: Array<Omit<NavItem, "group">> = [
    { key: "home", label: "בית", href: paths.org(orgId), icon: HomeIcon, exact: true, mobile: true },
    { key: "leads", label: terms.lead.plural, href: paths.leads(orgId), icon: InboxIcon, mobile: true, except: [paths.leadsWaiting(orgId)] },
    // SPD-01 (owner, 9 November 2026): the leads nobody answered yet, with the count of those nobody owns; under "עוד" on a phone
    // SPD-01 (lead's interim choice): the counter counts leads nobody owns, which the "everything I see" tab lists
    { key: "waiting", label: waitingPlural(terms.lead), href: `${paths.leadsWaiting(orgId)}?who=all`, icon: PhoneIcon, mobile: false },
    // MSG-07: the conversation inbox of every channel, under "עוד" on a phone; not for a viewer, like the waiting leads
    { key: "inbox", label: "שיחות", href: inboxPath(orgId), icon: ChatIcon, mobile: false },
    { key: "contacts", label: terms.contact.plural, href: paths.contacts(orgId), icon: UsersIcon, mobile: !modules.leads },
    { key: "companies", label: "חברות", href: paths.companies(orgId), icon: BuildingIcon, mobile: false },
    { key: "deals", label: terms.deal.plural, href: paths.deals(orgId), icon: BoardIcon, mobile: true },
    { key: "tasks", label: "משימות", href: paths.tasks(orgId), icon: CheckSquareIcon, mobile: true },
    // QUO-16 (owner, 18 October 2026): under "עוד" on a phone. Shown to everyone, like deals and products: the menu does
    // not know the plan's features
    { key: "quotes", label: "הצעות מחיר", href: quotesPath(orgId), icon: QuoteIcon, mobile: false },
    // APR-02 (owner (571) ב): the approvals waiting for me, under "עוד" on a phone; owners, admins and managers only
    ...(options.approvals ? [{ key: "approvals", label: "אישורים", href: approvalsPath(orgId), icon: CheckIcon, mobile: false }] : []),
    // ORD-01: under "עוד" on a phone; only while the plan holds orders and the business switched them on (withOrdersPlan)
    { key: "orders", label: "הזמנות", href: ordersPath(orgId), icon: OrderIcon, mobile: false },
    // EXP-01 (owner (903) ג): under "עוד" on a phone; only while the plan holds expenses and the business switched them on
    // (withExpensesPlan); the page itself asks for cost rights
    { key: "expenses", label: "הוצאות", href: expensesPath(orgId), icon: FormIcon, mobile: false },
    // CAL-02: under "עוד" on a phone; the four bottom-bar places stay as they are
    { key: "calendar", label: "יומן", href: calendarPath(orgId), icon: CalendarIcon, mobile: false },
    // PRD-01: under "עוד" on a phone
    { key: "products", label: "מוצרים", href: productsPath(orgId), icon: TagIcon, mobile: false },
    { key: "reports", label: "דוחות", href: paths.reports(orgId), icon: ChartIcon, mobile: false },
    { key: "settings", label: "הגדרות", href: paths.settings(orgId), icon: SettingsIcon, mobile: false },
  ];
  return items
    .filter((item) => moduleOn(item.key, modules) && !(options.viewer && (item.key === "waiting" || item.key === "inbox")))
    .map((item) => ({ ...item, group: navGroup(item.key) }));
}

/** LEAD-08: whether a menu or "+" entry belongs to a module the business switched off (ORD-01: orders also need the plan). */
function moduleOn(key: string, modules: OrgModules): boolean {
  if (key === "leads" || key === "lead" || key === "waiting") return modules.leads;
  if (key === "companies" || key === "company") return modules.companies;
  if (key === "orders" || key === "order") return modules.orders;
  if (key === "expenses") return modules.expenses;
  return true;
}

export type CreateItem = {
  key: "lead" | "contact" | "company" | "deal" | "task" | "card_scan" | "document_scan" | "quick_sale";
  label: string;
  href: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

/** REC-08: what the "+" button of the top bar can create; each opens that type's own create screen. */
export function createItems(
  orgId: string,
  terms: OrgTerms = DEFAULT_TERMS,
  modules: OrgModules = DEFAULT_MODULES,
  // GAP-08: the quick sale, for whoever records payments while the plan holds payments
  // BIZ-06 (owner (746) ב): "סריקת כרטיס" while AI is on and open; it opens the new lead's screen (the new contact's while
  // leads are off) with the scan already open; "סריקת מסמך" beside it (BIZ-06 completion)
  options: { quickSale?: boolean; cardScan?: boolean } = {},
): CreateItem[] {
  const items: CreateItem[] = [
    { key: "lead", label: terms.lead.newOne, href: paths.leadNew(orgId), icon: InboxIcon },
    { key: "contact", label: terms.contact.newOne, href: paths.contactNew(orgId), icon: UsersIcon },
    { key: "company", label: "חברה חדשה", href: paths.companyNew(orgId), icon: BuildingIcon },
    { key: "deal", label: terms.deal.newOne, href: paths.dealNew(orgId), icon: BoardIcon },
    { key: "task", label: "משימה חדשה", href: paths.taskNew(orgId), icon: CheckSquareIcon },
  ];
  if (options.cardScan) {
    const href = modules.leads ? paths.leadNew(orgId) : paths.contactNew(orgId);
    items.push({ key: "card_scan", label: "סריקת כרטיס ביקור", href: `${href}?scan=1`, icon: CameraIcon });
    // BIZ-06 completion: the document scan beside it, on the same screen with the document scan open
    items.push({ key: "document_scan", label: "סריקת מסמך", href: `${href}?scan=document`, icon: FormIcon });
  }
  if (options.quickSale) items.push({ key: "quick_sale", label: "מכירה מהירה", href: quickSalePath(orgId), icon: BoltIcon });
  return items.filter((item) => moduleOn(item.key, modules));
}

export function isActive(pathname: string, item: NavItem): boolean {
  const under = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  // an entry may carry a query (the waiting leads' tab); the path alone decides
  const href = item.href.split("?")[0];
  if (item.exact) return pathname === href;
  return under(href) && !(item.except ?? []).some(under);
}

/** SPD-01: the counter next to a menu entry ("99+" past 99); null when there is nothing to show. */
export function navCountText(count: number | null | undefined): string | null {
  if (count === null || count === undefined || !Number.isFinite(count) || count <= 0) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
}
