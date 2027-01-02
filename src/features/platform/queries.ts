import "server-only";

import { cache } from "react";

import type { Json, PlatformRole, PlanRow } from "@/lib/database.types";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";
import { must, errorCode } from "@/lib/db-read";

import { parseOrgCosts, parseUnitPrices, type OrgCosts, type UnitPrice } from "./costs";
import { parseOrgHealth, type OrgHealth } from "./health";
import { parseMetaCostReview, type MetaCostReview } from "./meta-cost";
import { parseProductUsage, PRODUCT_USAGE_PAGE_SIZE, type ProductUsage, type ProductUsageGrain } from "./product-usage";
import type { AdminSubprocessor } from "./subprocessors";
import type { AdminVatRate } from "./vat-rates";

export type PlatformMe = { role: PlatformRole; needsMfa: boolean };

type Obj = Record<string, unknown>;
const obj = (value: Json | null): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});

/** The caller's platform role, or null for everyone else. Memoized per request. */
export const getPlatformMe = cache(async (): Promise<PlatformMe | null> => {
  const supabase = await createClient();
  const data = must(await supabase.rpc("platform_me"), "platform_me");
  const me = obj(data);
  if (typeof me.role !== "string") return null;
  return { role: me.role as PlatformRole, needsMfa: me.needs_mfa === true };
});

/**
 * For each admin page: the caller's platform role once they passed the second
 * step, else null (the page renders nothing; the layout shows the gate or a 404).
 * Pages check this themselves: Next renders a page in parallel with its layout.
 */
export async function platformReady(): Promise<PlatformMe | null> {
  const me = await getPlatformMe();
  return me && !me.needsMfa ? me : null;
}

async function call(
  name: "platform_metrics" | "platform_staff_list" | "platform_plan_waitlist" | "platform_consent_health" | "platform_trial_end_status" | "platform_suspension_cancel_status"
    | "platform_suspended_lead_notices_status" | "platform_subscription_end_deletion_status",
): Promise<Json> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc(name);
  if (error) throw new Error(`${name} failed: ${errorCode(error)}`);
  return data;
}

export async function getPlatformMetrics(): Promise<Obj> {
  return obj(await call("platform_metrics"));
}

/** How many people asked "עדכנו אותי כשזה זמין", per plan key. */
export async function getPlanWaitlistCounts(): Promise<Record<string, number>> {
  const data = obj(await call("platform_plan_waitlist"));
  return Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Number(value) || 0]));
}

export type ConsentHealth = { keyPresent: boolean; pendingErasures: number; erasuresStopped: number; unhashedOptOuts: number; erasureFailures7d: number };

/** The consent hash key and paused privacy erasures (CNS, owner's decision of 13 October 2026). */
export async function getConsentHealth(): Promise<ConsentHealth> {
  const h = obj(await call("platform_consent_health"));
  const n = (value: unknown) => Number(value ?? 0) || 0;
  return {
    keyPresent: h.key_present === true,
    pendingErasures: n(h.pending_erasures),
    erasuresStopped: n(h.erasures_stopped),
    unhashedOptOuts: n(h.unhashed_optouts_total),
    erasureFailures7d: n(h.erasure_failures_last_7d),
  };
}

/** The panel's warning lines; empty when all is well. Plain Hebrew, no personal data. */
export function consentHealthWarnings(h: ConsentHealth): string[] {
  const lines: string[] = [];
  if (!h.keyPresent) lines.push("מפתח ההסכמות חסר");
  if (h.pendingErasures > 0) lines.push(`${h.pendingErasures} מחיקות ממתינות`);
  if (h.erasureFailures7d > 0) lines.push(`${h.erasureFailures7d} כשלים בהשלמת מחיקה בשבוע האחרון`);
  if (h.erasuresStopped > 0) lines.push(`${h.erasuresStopped} מחיקות שהפסיקו לנסות להשלים (נדרש טיפול)`);
  if (h.unhashedOptOuts > 0) lines.push(`${h.unhashedOptOuts} בקשות הסרה שעוד לא ניתן לבדוק`);
  return lines;
}

/** BIL-08: the trial-end switch and how many businesses it covers. */
export type TrialEndStatus = { enabled: boolean; enabledAt: string | null; waiting: number; inGrace: number; readOnly: number; closed: number; assigned: number };

export async function getTrialEndStatus(): Promise<TrialEndStatus> {
  const data = obj(await call("platform_trial_end_status"));
  const n = (value: unknown) => Number(value) || 0;
  return {
    enabled: data.enabled === true,
    enabledAt: typeof data.enabled_at === "string" ? data.enabled_at : null,
    waiting: n(data.waiting),
    inGrace: n(data.in_grace),
    readOnly: n(data.read_only),
    closed: n(data.closed),
    assigned: n(data.assigned),
  };
}

/** BIL-09: the switch that cancels a business 90 days after it was suspended, and what it covers. */
export type SuspensionCancelStatus = { enabled: boolean; enabledAt: string | null; suspended: number; planned: number; cancelled: number };

export async function getSuspensionCancelStatus(): Promise<SuspensionCancelStatus> {
  const data = obj(await call("platform_suspension_cancel_status"));
  const n = (value: unknown) => Number(value) || 0;
  return {
    enabled: data.enabled === true,
    enabledAt: typeof data.enabled_at === "string" ? data.enabled_at : null,
    suspended: n(data.suspended),
    planned: n(data.planned),
    cancelled: n(data.cancelled),
  };
}

/** BIL-11: one business waiting for its deletion after its subscription ended (dates only). */
export type SubscriptionEndItem = {
  orgId: string;
  business: string;
  status: string;
  endedAt: string;
  deleteAt: string;
  told30: boolean;
  told7: boolean;
  failures: number;
  gaveUp: boolean;
};

/** BIL-11: the switch that deletes a business 90 days after its subscription ended, and what it covers. */
export type SubscriptionEndStatus = {
  enabled: boolean;
  enabledAt: string | null;
  purgeReady: boolean;
  ended: number;
  waiting: number;
  told30: number;
  told7: number;
  failing: number;
  stopped: number;
  deleted: number;
  items: SubscriptionEndItem[];
};

export async function getSubscriptionEndStatus(): Promise<SubscriptionEndStatus> {
  const data = obj(await call("platform_subscription_end_deletion_status"));
  const n = (value: unknown) => Number(value) || 0;
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  const items = Array.isArray(data.items) ? data.items : [];
  return {
    enabled: data.enabled === true,
    enabledAt: typeof data.enabled_at === "string" ? data.enabled_at : null,
    purgeReady: data.purge_ready === true,
    ended: n(data.ended),
    waiting: n(data.waiting),
    told30: n(data.told_30),
    told7: n(data.told_7),
    failing: n(data.failing),
    stopped: n(data.stopped),
    deleted: n(data.deleted),
    items: items.map((raw) => {
      const item = obj(raw);
      return {
        orgId: str(item.organization_id),
        business: str(item.business),
        status: str(item.status),
        endedAt: str(item.ended_at),
        deleteAt: str(item.delete_at),
        told30: typeof item.notice_30_at === "string",
        told7: typeof item.notice_7_at === "string",
        failures: n(item.failures),
        gaveUp: typeof item.gave_up_at === "string",
      };
    }),
  };
}

/** New-lead notices to the owner of a suspended business (0163): the switch and the leads still waiting to be told. */
export type SuspendedLeadNoticesStatus = { enabled: boolean; enabledAt: string | null; waiting: number };

export async function getSuspendedLeadNoticesStatus(): Promise<SuspendedLeadNoticesStatus> {
  const data = obj(await call("platform_suspended_lead_notices_status"));
  return {
    enabled: data.enabled === true,
    enabledAt: typeof data.enabled_at === "string" ? data.enabled_at : null,
    waiting: Number(data.waiting) || 0,
  };
}

export async function listPlatformStaff(): Promise<Obj[]> {
  return (await call("platform_staff_list")) as Obj[];
}

export type OrgListFilters = { search: string | null; status: string | null; plan: string | null; page: number };
export const ORGS_PAGE_SIZE = 50;

export async function listPlatformOrgs(filters: OrgListFilters): Promise<{ total: number; rows: Obj[] }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_list_orgs", {
    p_search: filters.search,
    p_status: filters.status,
    p_plan: filters.plan,
    p_limit: ORGS_PAGE_SIZE,
    p_offset: (filters.page - 1) * ORGS_PAGE_SIZE,
  });
  if (error) throw new Error(`platform_list_orgs failed: ${errorCode(error)}`);
  const result = obj(data);
  return { total: Number(result.total ?? 0), rows: (result.rows as Obj[]) ?? [] };
}

export async function getPlatformOrg(orgId: string): Promise<Obj | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_org", { p_org: orgId });
  if (error) throw new Error(`platform_org failed: ${errorCode(error)}`);
  return data ? obj(data) : null;
}

/** CMP-06 (owner (1159) א): whether the platform switched off the business's landing pages (same shape as the QR switch). */
export async function getLandingPageBlock(orgId: string): Promise<QrExternalBlock> {
  const supabase = await createClient();
  const data = obj(must(await supabase.rpc("platform_landing_page_block", { p_org: orgId }), "platform_landing_page_block"));
  return {
    blocked: data.blocked === true,
    reason: typeof data.reason === "string" ? data.reason : null,
    changedAt: typeof data.changed_at === "string" ? data.changed_at : null,
  };
}

/** BIZ-03 (owner, 27 October 2026, answer (ה)): whether the platform switched off the business's external QR links. */
export type QrExternalBlock = { blocked: boolean; reason: string | null; changedAt: string | null };

export async function getQrExternalBlock(orgId: string): Promise<QrExternalBlock> {
  const supabase = await createClient();
  const data = obj(must(await supabase.rpc("platform_qr_external_block", { p_org: orgId }), "platform_qr_external_block"));
  return {
    blocked: data.blocked === true,
    reason: typeof data.reason === "string" ? data.reason : null,
    changedAt: typeof data.changed_at === "string" ? data.changed_at : null,
  };
}

/** RVW-124, owner (452) ב: a business's caps on new invoice issue requests, as platform staff see them (null = not read). */
export type InvoiceIssueCap = {
  daily: number;
  hourly: number;
  dailyOverride: number | null;
  hourlyOverride: number | null;
  dailyDefault: number;
  hourlyDefault: number;
  today: number;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseInvoiceIssueCap(value: unknown): InvoiceIssueCap | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const d = value as Obj;
  const daily = num(d.daily);
  const hourly = num(d.hourly);
  const dailyDefault = num(d.daily_default);
  const hourlyDefault = num(d.hourly_default);
  if (daily === null || hourly === null || dailyDefault === null || hourlyDefault === null) return null;
  return { daily, hourly, dailyOverride: num(d.daily_override), hourlyOverride: num(d.hourly_override), dailyDefault, hourlyDefault, today: num(d.today) ?? 0 };
}

export async function getInvoiceIssueCap(orgId: string): Promise<InvoiceIssueCap | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_invoice_issue_cap", { p_org: orgId });
  if (error) return null;
  return parseInvoiceIssueCap(data);
}

/** BIL-02..BIL-07: a business's subscription billing as platform staff see it (null = not read). */
export async function getPlatformBilling(orgId: string): Promise<Obj | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_billing", { p_org: orgId });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return null;
  return data as Obj;
}

export async function listPlatformLog(orgId: string | null, limit = 100): Promise<Obj[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_log_list", { p_org: orgId, p_limit: limit });
  if (error) throw new Error(`platform_log_list failed: ${errorCode(error)}`);
  return (data as Obj[]) ?? [];
}

export async function listPlans(): Promise<PlanRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("plans").select("*").order("position");
  if (error) throw new Error(`plans query failed: ${errorCode(error)}`);
  return data;
}

/** A user by email, with what support needs to check who is asking. Null when there is none. */
export async function findPlatformUser(email: string): Promise<Obj | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_find_user", { p_email: email });
  if (error) throw new Error(`platform_find_user failed: ${errorCode(error)}`);
  return data ? obj(data) : null;
}

/** ADM-01: every live VAT rate (cancelled rows left out), for the platform screen. A handful of rows. */
export async function listAdminVatRates(): Promise<AdminVatRate[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("vat_rates").select("id, effective_from, rate_bp, note").is("cancelled_at", null).order("effective_from", { ascending: false }),
    "vat rates",
  );
  return rows.map((row) => ({ id: row.id, effectiveFrom: row.effective_from, rateBp: row.rate_bp, note: row.note }));
}

/** ADM-01: every subprocessor entry, removed ones included (platform_list_subprocessors, all platform staff). */
export async function listAdminSubprocessors(): Promise<AdminSubprocessor[]> {
  const supabase = await createClient();
  const rows = must(await supabase.rpc("platform_list_subprocessors"), "platform_list_subprocessors");
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    dataCategories: row.data_categories,
    location: row.location,
    website: row.website,
    effectiveFrom: row.effective_from,
    endsOn: row.ends_on,
    cancelled: row.cancelled_at !== null,
  }));
}

/** ADM-01: how many notices an announcement would send now (platform owner only). */
export async function subprocessorAudience(): Promise<number> {
  const supabase = await createClient();
  return must(await supabase.rpc("platform_subprocessor_audience"), "platform_subprocessor_audience");
}

/** TRU-05: the health score of the given businesses (counts only; at most 200). A failed read gives an empty map. */
export async function getOrgHealth(orgIds: readonly string[]): Promise<Map<string, OrgHealth>> {
  const result = new Map<string, OrgHealth>();
  if (orgIds.length === 0) return result;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_org_health", { p_orgs: orgIds.slice(0, 200) });
  if (error) return result;
  for (const [id, value] of Object.entries(obj(data))) {
    const health = parseOrgHealth(value);
    if (health) result.set(id, health);
  }
  return result;
}

export type HealthWatchRow = OrgHealth & { id: string; name: string; status: string; planKey: string | null; createdAt: string };
export type HealthWatch = {
  summary: { businesses: number; older60: number; activeOlder60: number };
  offset: number;
  limit: number;
  checked: number;
  nextOffset: number | null;
  rows: HealthWatchRow[];
};
export const HEALTH_PAGE_SIZE = 100;

/** TRU-05: one page of live businesses (newest first) scored; the weak or weakening ones of it, weakening first. */
export async function getHealthWatch(offset: number): Promise<HealthWatch> {
  const supabase = await createClient();
  const data = obj(must(await supabase.rpc("platform_health_watch", { p_limit: HEALTH_PAGE_SIZE, p_offset: offset }), "platform_health_watch"));
  const s = obj((data.summary ?? null) as Json);
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const rows = (Array.isArray(data.rows) ? data.rows : []).flatMap((value): HealthWatchRow[] => {
    const health = parseOrgHealth(value);
    const r = value as Obj;
    if (!health || typeof r.id !== "string") return [];
    return [
      {
        ...health,
        id: r.id,
        name: typeof r.name === "string" ? r.name : "",
        status: typeof r.status === "string" ? r.status : "",
        planKey: typeof r.plan_key === "string" ? r.plan_key : null,
        createdAt: typeof r.created_at === "string" ? r.created_at : "",
      },
    ];
  });
  return {
    summary: { businesses: n(s.businesses), older60: n(s.older_60), activeOlder60: n(s.active_older_60) },
    offset: n(data.offset),
    limit: n(data.limit),
    checked: n(data.checked),
    nextOffset: typeof data.next_offset === "number" ? data.next_offset : null,
    rows,
  };
}

/** ADM-07: the unit prices the platform owner set (finance and the platform owner). */
export async function getUnitPrices(): Promise<UnitPrice[]> {
  const supabase = await createClient();
  return parseUnitPrices(must(await supabase.rpc("platform_unit_prices"), "platform_unit_prices"));
}

export const COSTS_PAGE_SIZE = 100;

/**
 * ADM-07: cost against payment (finance and the platform owner). One page of businesses for a month ("YYYY-MM"), or one
 * business for `months` months ending with it (one call, so its card logs one read).
 */
export async function getOrgCosts(month: string, opts: { orgId?: string; offset?: number; months?: number } = {}): Promise<OrgCosts | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_org_costs", {
    p_month: `${month}-01`,
    p_org: opts.orgId ?? null,
    p_limit: COSTS_PAGE_SIZE,
    p_offset: opts.offset ?? 0,
    p_months: opts.months ?? 1,
  });
  if (error) return null;
  return parseOrgCosts(data);
}

/**
 * OPS-11: product usage counts (platform owner, support, readonly, finance; logged). A failed read answers `{ ok: false }` with
 * `range` when the database refused the dates or the grain, else `error` (one redacted log line either way); a role the
 * function refuses reads as `error`, and the page checks the role first and says who may open it.
 */
export type ProductUsageRead = { ok: true; usage: ProductUsage } | { ok: false; reason: "range" | "error" };

export async function getProductUsage(opts: {
  from: string;
  to: string;
  grain: ProductUsageGrain;
  orgId?: string | null;
  offset?: number;
}): Promise<ProductUsageRead> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_product_usage", {
    p_from: opts.from,
    p_to: opts.to,
    p_grain: opts.grain,
    p_org: opts.orgId ?? null,
    p_limit: PRODUCT_USAGE_PAGE_SIZE,
    p_offset: opts.offset ?? 0,
  });
  if (error) {
    const refused = error.hint === "product_usage:range" || error.hint === "product_usage:grain";
    await serverLog(refused ? "warn" : "error", "product_usage.read_failed", {
      code: errorCode(error),
      reason: refused ? error.hint : null,
    });
    return { ok: false, reason: refused ? "range" : "error" };
  }
  const usage = parseProductUsage(data);
  if (!usage) {
    await serverLog("error", "product_usage.read_failed", { code: "malformed" });
    return { ok: false, reason: "error" };
  }
  return { ok: true, usage };
}

/**
 * Backlog 24: this quarter's Meta cost reminder (platform owner and finance). A failed read hides the card and logs one
 * line; it never breaks the page.
 */
export async function getMetaCostReview(): Promise<MetaCostReview | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_meta_cost_review");
  if (error) {
    await serverLog("error", "meta_cost.read_failed", { code: errorCode(error) });
    return null;
  }
  try {
    return parseMetaCostReview(data);
  } catch {
    await serverLog("error", "meta_cost.read_failed", { code: "malformed" });
    return null;
  }
}
