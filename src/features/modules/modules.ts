// LEAD-08: a business may switch the leads module or the companies module off (public.org_modules). Off hides the
// module in the app; it never removes data, and switching it back on shows everything again.

// ORD-01 (owner, 19 October 2026): orders are the opposite: off by default, switched on only while the plan has the
// `orders` key (the database refuses it otherwise, hint feature:orders). `ordersOfferClosed`: the one-time offer to
// switch them on, shown when a quote is accepted, was closed by an owner or admin.
// EXP-01 (owner (903) ג): expenses work like orders: off by default, switched on only while the plan has `expenses`.
// TKT-01: tickets as orders: off by default, switched on only while the plan has the `tickets` key (hint feature:tickets).
export type OrgModules = { leads: boolean; companies: boolean; orders: boolean; ordersOfferClosed: boolean; expenses: boolean; tickets: boolean };

/** No row, or a failed read: leads and companies on, orders off, as every business had before. */
export const DEFAULT_MODULES: OrgModules = { leads: true, companies: true, orders: false, ordersOfferClosed: false, expenses: false, tickets: false };

export type ModuleKey = "leads" | "companies" | "orders" | "expenses" | "tickets";

export const MODULE_LABELS: Record<ModuleKey, string> = { leads: "לידים", companies: "חברות", orders: "הזמנות", expenses: "הוצאות", tickets: "פניות שירות" };

type ModulesRow = {
  leads_enabled?: boolean | null;
  companies_enabled?: boolean | null;
  orders_enabled?: boolean | null;
  orders_offer_closed_at?: string | null;
  expenses_enabled?: boolean | null;
  tickets_enabled?: boolean | null;
};

/** The stored row as the app's switches; leads and companies are on unless stored off, orders only when stored on. */
export function modulesFromRow(row: ModulesRow | null): OrgModules {
  return {
    leads: row?.leads_enabled !== false,
    companies: row?.companies_enabled !== false,
    orders: row?.orders_enabled === true,
    ordersOfferClosed: Boolean(row?.orders_offer_closed_at),
    expenses: row?.expenses_enabled === true,
    tickets: row?.tickets_enabled === true,
  };
}

/**
 * ORD-01: the orders entries (menu) show only while the plan holds `orders` AND the business switched the module on. A
 * plan that lost the key leaves orders_enabled stored on, so the stored switch alone is not enough.
 */
export function withOrdersPlan(modules: OrgModules, ordersInPlan: boolean): OrgModules {
  return { ...modules, orders: modules.orders && ordersInPlan };
}

/** EXP-01: like orders, the expenses entry shows only while the plan holds `expenses` AND the business switched it on. */
export function withExpensesPlan(modules: OrgModules, expensesInPlan: boolean): OrgModules {
  return { ...modules, expenses: modules.expenses && expensesInPlan };
}

/** TKT-01: the tickets screens show only while the plan holds `tickets` AND the business switched the module on. */
export function withTicketsPlan(modules: OrgModules, ticketsInPlan: boolean): OrgModules {
  return { ...modules, tickets: modules.tickets && ticketsInPlan };
}
