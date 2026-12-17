import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { AD_TRIGGER_KINDS, type AdTriggerKind } from "./model";
import type { AdPlatform } from "./providers/types";

export type AdPlatformSettings = { conversionsOn: boolean; spendOn: boolean; relevantStatusIds: string[] };
export type AdAccount = {
  id: string;
  platform: AdPlatform;
  accountId: string;
  name: string;
  status: "pending" | "connected" | "disconnected" | "error";
  secretSetAt: string | null;
  /** the account was proven by a successful call with its token (server only) */
  verified: boolean;
  /** another business holds this account verified: this connection neither sends nor pulls */
  takenElsewhere: boolean;
};
export type AdMapping = {
  id: string;
  platform: AdPlatform;
  triggerKind: AdTriggerKind;
  statusId: string | null;
  stageId: string | null;
  eventName: string;
  isActive: boolean;
};
export type AdSummary = {
  events: Array<{ platform: string; state: string; count: number }>;
  refusals: Array<{ platform: string; code: string; count: number }>;
  pulls: Array<{ platform: string; day: string; state: string; code: string | null; rows: number | null }>;
};

const STATUSES = new Set(["pending", "connected", "disconnected", "error"]);
const isPlatform = (v: string): v is AdPlatform => v === "meta" || v === "google";

/** ADS-02 .. ADS-04: the business's two switches (no row = both off). */
export async function getAdPlatformSettings(orgId: string): Promise<AdPlatformSettings> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("ad_platform_settings").select("conversions_on, spend_on, relevant_status_ids").eq("organization_id", orgId),
    "ad platform settings",
  );
  const row = rows[0];
  return { conversionsOn: row?.conversions_on ?? false, spendOn: row?.spend_on ?? false, relevantStatusIds: row?.relevant_status_ids ?? [] };
}

/** The business's ad accounts (owners and admins; RLS decides). The token is never readable here. */
export async function listAdAccounts(orgId: string): Promise<AdAccount[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("integrations")
      .select("id, provider, external_id, name, status, secret_set_at, verified_at")
      .eq("organization_id", orgId)
      .in("provider", ["meta_ads", "google_ads"])
      .order("created_at")
      .order("id"),
    "ad accounts",
  );
  // the business's own connections whose account another business holds verified (a definer answering ids only)
  const taken = rows.length === 0 ? [] : (must(await supabase.rpc("ad_accounts_taken", { p_org: orgId }), "ad accounts taken") ?? []);
  const takenIds = new Set<string>(Array.isArray(taken) ? taken : []);
  return rows.map((row) => ({
    id: row.id,
    platform: row.provider === "google_ads" ? "google" : "meta",
    accountId: row.external_id ?? "",
    name: row.name,
    status: (STATUSES.has(row.status) ? row.status : "pending") as AdAccount["status"],
    secretSetAt: row.secret_set_at,
    verified: row.verified_at !== null,
    takenElsewhere: takenIds.has(row.id),
  }));
}

export async function listAdMappings(orgId: string): Promise<AdMapping[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("ad_event_mappings")
      .select("id, platform, trigger_kind, status_id, stage_id, event_name, is_active")
      .eq("organization_id", orgId)
      .order("platform")
      .order("created_at")
      .order("id"),
    "ad event mappings",
  );
  return rows.flatMap((row) =>
    isPlatform(row.platform) && (AD_TRIGGER_KINDS as readonly string[]).includes(row.trigger_kind)
      ? [
          {
            id: row.id,
            platform: row.platform,
            triggerKind: row.trigger_kind as AdTriggerKind,
            statusId: row.status_id,
            stageId: row.stage_id,
            eventName: row.event_name,
            isActive: row.is_active,
          },
        ]
      : [],
  );
}

/** The last 30 days' event counts and each platform's last pull (owners and admins). A failed read answers null. */
export async function getAdSummary(orgId: string): Promise<AdSummary | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ad_platform_summary", { p_org: orgId });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>) : []);
  return {
    events: arr(r.events).map((e) => ({ platform: String(e.platform), state: String(e.state), count: Number(e.count) || 0 })),
    refusals: arr(r.refusals).map((e) => ({ platform: String(e.platform), code: String(e.code), count: Number(e.count) || 0 })),
    pulls: arr(r.pulls).map((e) => ({
      platform: String(e.platform),
      day: String(e.day),
      state: String(e.state),
      code: typeof e.code === "string" ? e.code : null,
      rows: typeof e.rows === "number" ? e.rows : null,
    })),
  };
}

/** The lead statuses and the deal stages a mapping may name (members read them). */
export async function listAdTargets(orgId: string) {
  const supabase = await createClient();
  const [statuses, stages, pipelines] = await Promise.all([
    supabase.from("lead_statuses").select("id, name, kind, position").eq("organization_id", orgId).order("position").order("id"),
    supabase.from("stages").select("id, name, pipeline_id, position").eq("organization_id", orgId).order("position").order("id"),
    supabase.from("pipelines").select("id, name, deleted_at").eq("organization_id", orgId).order("position").order("id"),
  ]);
  const pipelineRows = must(pipelines, "pipelines").filter((p) => p.deleted_at === null);
  const pipelineName = new Map(pipelineRows.map((p) => [p.id, p.name]));
  return {
    statuses: must(statuses, "lead statuses").map((s) => ({ id: s.id, name: s.name })),
    stages: must(stages, "stages")
      .filter((s) => pipelineName.has(s.pipeline_id))
      .map((s) => ({ id: s.id, name: pipelineRows.length > 1 ? `${pipelineName.get(s.pipeline_id)}: ${s.name}` : s.name })),
  };
}
