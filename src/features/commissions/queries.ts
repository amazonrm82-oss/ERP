import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  overviewSchema,
  statementSchema,
  type CommissionBasis,
  type CommissionKind,
  type CommissionOverviewRow,
  type CommissionStatement,
  type Tier,
} from "./model";

export type CommissionPlan = {
  id: string;
  name: string;
  basis: CommissionBasis;
  kind: CommissionKind;
  rateBp: number | null;
  fixedAgorot: number | null;
  tiers: Tier[];
  isActive: boolean;
  rules: Array<{ id: string; productId: string | null; categoryId: string | null; rateBp: number }>;
  memberIds: string[];
};

/** CMS-01: the business's plans with their rules and members (owners and admins only; RLS answers nothing to others). */
export async function listCommissionPlans(orgId: string): Promise<CommissionPlan[]> {
  const supabase = await createClient();
  const [plans, rules, members] = await Promise.all([
    supabase
      .from("commission_plans")
      .select("id, name, basis, kind, rate_bp, fixed_agorot, tiers, is_active")
      .eq("organization_id", orgId)
      .order("name", { ascending: true })
      .order("id", { ascending: true }),
    supabase.from("commission_plan_rules").select("id, plan_id, product_id, category_id, rate_bp").eq("organization_id", orgId).order("id"),
    supabase.from("commission_plan_members").select("plan_id, user_id").eq("organization_id", orgId).order("user_id"),
  ]);
  const planRows = must(plans, "commission_plans") ?? [];
  const ruleRows = must(rules, "commission_plan_rules") ?? [];
  const memberRows = must(members, "commission_plan_members") ?? [];
  return planRows.map((row) => ({
    id: row.id,
    name: row.name,
    basis: row.basis as CommissionBasis,
    kind: row.kind as CommissionKind,
    rateBp: row.rate_bp,
    fixedAgorot: row.fixed_agorot,
    tiers: Array.isArray(row.tiers) ? (row.tiers as Tier[]) : [],
    isActive: row.is_active,
    rules: ruleRows
      .filter((rule) => rule.plan_id === row.id)
      .map((rule) => ({ id: rule.id, productId: rule.product_id, categoryId: rule.category_id, rateBp: rule.rate_bp })),
    memberIds: memberRows.filter((member) => member.plan_id === row.id).map((member) => member.user_id),
  }));
}

/** CMS-04: one person's statement for a month (whoever may see it; the database hides profit and rates from others). */
export async function getCommissionStatement(orgId: string, userId: string, month: string): Promise<CommissionStatement> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("commission_statement", { p_org: orgId, p_user: userId, p_month: month }), "commission_statement");
  return statementSchema.parse(data);
}

/** CMS-04: the month's statements the caller may see (totals only). */
export async function getCommissionOverview(orgId: string, month: string): Promise<CommissionOverviewRow[]> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("commission_overview", { p_org: orgId, p_month: month }), "commission_overview");
  return overviewSchema.parse(data);
}

export type CommissionSplit = { id: string; userId: string; shareBp: number };

/** CMS-03: a deal's splits (whoever reads the deal). */
export async function listDealSplits(orgId: string, dealId: string): Promise<CommissionSplit[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase.from("commission_splits").select("id, user_id, share_bp").eq("organization_id", orgId).eq("deal_id", dealId).order("created_at").order("id"),
      "commission_splits",
    ) ?? [];
  return rows.map((row) => ({ id: row.id, userId: row.user_id, shareBp: row.share_bp }));
}

/** The business's month today ("YYYY-MM-01") in its own zone. */
export function currentMonth(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}-01`;
}

/** CMS-01: the products (offerable, first 500 by name) and categories a rule may name. */
export async function listRuleTargets(orgId: string): Promise<Array<{ value: string; label: string }>> {
  const supabase = await createClient();
  const [products, categories] = await Promise.all([
    supabase.from("products").select("id, name").eq("organization_id", orgId).eq("is_active", true).is("archived_at", null).order("name").order("id").limit(500),
    supabase.from("product_categories").select("id, name, parent_id").eq("organization_id", orgId).order("name").order("id").limit(200),
  ]);
  const productRows = must(products, "products") ?? [];
  const categoryRows = must(categories, "product_categories") ?? [];
  return [
    ...categoryRows.map((row) => ({ value: `category:${row.id}`, label: `קטגוריה: ${row.name}` })),
    ...productRows.map((row) => ({ value: `product:${row.id}`, label: `מוצר: ${row.name}` })),
  ];
}
