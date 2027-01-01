import "server-only";

import { unstable_rethrow } from "next/navigation";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";
import { getOrgContext } from "@/features/shell/queries";

import { isAiTone, type AiTone } from "./tone";

export type AiUsageSummary = {
  enabled: boolean;
  month: string;
  // null = no cap
  quota: number | null;
  used: number;
  byUser: { userId: string | null; credits: number; actions: number }[];
  // AUT-14 (701) ב: the automations' own cap (null = none) and use this month
  automationCap: number | null;
  automationUsed: number;
};

export type AiUsageLine = {
  id: string;
  userId: string | null;
  action: string;
  credits: number;
  outcome: string;
  model: string | null;
  inputTrimmed: boolean;
  creditsReturned: boolean;
  // AUT-14: an automation's AI step (no person)
  byAutomation: boolean;
  createdAt: string;
};

/** AI-02: the month's quota and use per person, for owners and admins (public.ai_usage_summary); null for anyone else. */
export async function getAiUsageSummary(orgId: string): Promise<AiUsageSummary | null> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("ai_usage_summary", { p_org: orgId }), "ai usage summary") as {
    allowed?: boolean;
    enabled?: boolean;
    month?: string;
    quota?: number | string | null;
    used?: number;
    by_user?: { user_id: string | null; credits: number; actions: number }[];
    automation_cap?: number | string | null;
    automation_used?: number;
  } | null;
  if (!data?.allowed) return null;
  return {
    enabled: data.enabled === true,
    month: data.month ?? "",
    quota: data.quota === null || data.quota === undefined ? null : Number(data.quota),
    used: Number(data.used ?? 0),
    byUser: (data.by_user ?? []).map((u) => ({ userId: u.user_id, credits: Number(u.credits), actions: Number(u.actions) })),
    automationCap: data.automation_cap === null || data.automation_cap === undefined ? null : Number(data.automation_cap),
    automationUsed: Number(data.automation_used ?? 0),
  };
}

export type AiAvailability = { inForce: boolean; opensOn: string | null };

/**
 * (714) ב: whether AI may run at all (its own subprocessor entry is in force) and, while not, the day it opens
 * (public.ai_availability; the platform's public facts only).
 */
export async function getAiAvailability(): Promise<AiAvailability> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("ai_availability"), "ai availability") as { in_force?: unknown; opens_on?: unknown } | null;
  return {
    inForce: data?.in_force === true,
    opensOn: typeof data?.opens_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.opens_on) ? data.opens_on : null,
  };
}

/** AI-01: whether AI is on in the business (every member reads the switch; no row = off). */
export async function getAiEnabled(orgId: string): Promise<boolean> {
  const supabase = await createClient();
  const row = must(await supabase.from("ai_settings").select("enabled").eq("organization_id", orgId).maybeSingle(), "ai settings");
  return row?.enabled === true;
}

/** AI-01 / AI-04 / AIX-05: the switch, the tone, the business's own voice and its knowledge for drafts (no row = off, none). */
export async function getAiSettings(orgId: string): Promise<{ enabled: boolean; tone: AiTone | null; toneNote: string | null; knowledge: string | null }> {
  const supabase = await createClient();
  const row = must(await supabase.from("ai_settings").select("enabled, tone, tone_note, knowledge_text").eq("organization_id", orgId).maybeSingle(), "ai settings");
  return {
    enabled: row?.enabled === true,
    tone: isAiTone(row?.tone) ? row.tone : null,
    toneNote: typeof row?.tone_note === "string" && row.tone_note !== "" ? row.tone_note : null,
    // AIX-05: what reply drafts may answer from
    knowledge: typeof row?.knowledge_text === "string" && row.knowledge_text !== "" ? row.knowledge_text : null,
  };
}

/** AI-02: the newest usage lines the caller reads (owners/admins: the business's; a person: their own). No text. */
export async function listAiUsage(orgId: string, limit = 50): Promise<AiUsageLine[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("ai_usage_log")
      .select("id, user_id, action, credits, outcome, model, input_trimmed, credits_returned, by_automation, created_at")
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit),
    "ai usage log",
  );
  return (rows ?? []).map((r) => ({
    id: r.id,
    userId: r.user_id,
    action: r.action,
    credits: r.credits,
    outcome: r.outcome,
    model: r.model,
    inputTrimmed: r.input_trimmed,
    creditsReturned: r.credits_returned,
    byAutomation: r.by_automation === true,
    createdAt: r.created_at,
  }));
}

/**
 * AI-04 (704 ב, 705 א, 709 ב): whether a record's send windows offer "ניסוח עם AI" (AI on in the business, and a person who
 * may write and is not a viewer; the database refuses them a credit anyway) and the business's tone, which each draft
 * window preselects. null = not offered. A failed read offers nothing and never breaks the page.
 */
export async function aiDraftDefaults(orgId: string): Promise<{ tone: AiTone | null } | null> {
  try {
    const context = await getOrgContext(orgId);
    if (!context.canWrite || context.role === "viewer") return null;
    const settings = await getAiSettings(orgId);
    return settings.enabled ? { tone: settings.tone } : null;
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}

/**
 * AUT-14: whether the plan offers the automation AI step (the automations' cap above 0, or no cap) and whether AI is on
 * (public.ai_automation_status, every member). A failed read offers nothing and never breaks the builder.
 */
export async function getAiAutomationStatus(orgId: string): Promise<{ available: boolean; enabled: boolean; sensitive: boolean }> {
  const none = { available: false, enabled: false, sensitive: false };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("ai_automation_status", { p_org: orgId });
    if (error) return none;
    const r = data as { allowed?: unknown; available?: unknown; enabled?: unknown; sensitive?: unknown } | null;
    // review L5: sensitive mode on = an AI step sends nothing (the builder says so)
    return { available: r?.allowed === true && r.available === true, enabled: r?.enabled === true, sensitive: r?.sensitive === true };
  } catch (error) {
    unstable_rethrow(error);
    return none;
  }
}
