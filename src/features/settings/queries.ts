import "server-only";

import { cache } from "react";

import { getUserNames } from "@/features/shell/queries";
import type { MembershipRole, MembershipStatus, RecordVisibility, SeatType } from "@/lib/database.types";
import { createClient } from "@/lib/supabase/server";
import { must, errorCode } from "@/lib/db-read";
import { effectiveFeature, effectiveLimits } from "@/lib/plan-keys";
import { pdfQuotaZero } from "@/features/plans/pdf-quota";

import { primaryTeamState, type PrimaryTeamState } from "./primary-team";
import { teamTree } from "./team-tree";

export type OrganizationSettings = {
  name: string;
  industry: string | null;
  teamSize: string | null;
  phone: string | null;
  /** MSG-02 (104): the business's website; its registered domain may appear in a service message */
  website: string | null;
  recordVisibility: RecordVisibility;
  requireMfa: boolean;
};

export async function getOrganizationSettings(orgId: string): Promise<OrganizationSettings | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organizations")
    .select("name, industry, team_size, phone, website, record_visibility, require_mfa")
    .eq("id", orgId)
    .maybeSingle();
  if (error) {
    throw new Error(`organization settings query failed: ${errorCode(error)}`);
  }
  if (!data) {
    return null;
  }
  return {
    name: data.name,
    industry: data.industry,
    teamSize: data.team_size,
    phone: data.phone,
    website: data.website,
    recordVisibility: data.record_visibility,
    requireMfa: data.require_mfa,
  };
}

// the plan's features and the organization's overrides, read once per request (FXC-09: several cards and a list filter ask)
const readPlanFeatures = cache(async (orgId: string): Promise<{ features: unknown; overrides: unknown } | null> => {
  const supabase = await createClient();
  const subscription = must(await supabase
    .from("subscriptions")
    .select("plan_key, feature_overrides")
    .eq("organization_id", orgId)
    .maybeSingle(), "subscriptions");
  if (!subscription) {
    return null;
  }
  const plan = must(await supabase.from("plans").select("features").eq("key", subscription.plan_key).maybeSingle(), "plans");
  if (!plan) {
    return null;
  }
  return { features: plan.features, overrides: subscription.feature_overrides };
});

// the plan's limits and the organization's overrides, read once per request
const readPlanLimits = cache(async (orgId: string): Promise<Record<string, unknown> | null> => {
  const supabase = await createClient();
  const subscription = must(await supabase
    .from("subscriptions")
    .select("plan_key, limit_overrides")
    .eq("organization_id", orgId)
    .maybeSingle(), "subscriptions");
  if (!subscription) return null;
  const plan = must(await supabase.from("plans").select("limits").eq("key", subscription.plan_key).maybeSingle(), "plans");
  if (!plan) return null;
  return effectiveLimits(plan.limits, subscription.limit_overrides);
});

/**
 * Owner (337) א: whether the business's monthly PDF quota is exactly zero (the free plan), as app.org_limit() decides it.
 * The report and order PDF buttons then say "זמין מחבילת אישית"; a failed read answers false (the server still decides).
 */
export async function orgPdfQuotaZero(orgId: string): Promise<boolean> {
  const limits = await readPlanLimits(orgId).catch(() => null);
  return limits ? pdfQuotaZero(limits.max_pdf_per_month) : false;
}

/**
 * A business's effective quota for one key, as app.org_limit() decides it (the plan, then the business's override; null = no
 * cap). undefined when it cannot be read (the server still decides).
 */
export async function orgLimit(orgId: string, key: string): Promise<number | null | undefined> {
  const limits = await readPlanLimits(orgId).catch(() => null);
  if (!limits) return undefined;
  const value = limits[key];
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Effective feature flag (plan + per-organization override), as app.org_has_feature() computes it. */
export async function orgHasFeature(orgId: string, key: string): Promise<boolean> {
  const read = await readPlanFeatures(orgId);
  // the same rule as app.org_has_feature(), wave 2 defaults included
  return read ? effectiveFeature(key, read.features, read.overrides) : false;
}

export type Member = {
  userId: string;
  name: string;
  email: string | null;
  role: MembershipRole;
  seatType: SeatType;
  status: MembershipStatus;
  isAvailable: boolean;
  joinedAt: string;
};

const ROLE_ORDER: MembershipRole[] = ["owner", "admin", "manager", "member", "viewer"];

/**
 * Everyone in the organization, active first, then by role and name.
 * Admins also see suspended members; for others RLS returns active rows only
 * (a suspended user is no longer a member, and their row is hidden with them).
 */
// Memoized per request (FXC-09): a list page, its filter and its table cells ask for it several times.
export const listMembers = cache(async (orgId: string): Promise<Member[]> => {
  const supabase = await createClient();
  const { data: memberships, error } = await supabase
    .from("memberships")
    .select("user_id, role, seat_type, status, is_available, created_at")
    .eq("organization_id", orgId);
  if (error) {
    throw new Error(`memberships query failed: ${errorCode(error)}`);
  }
  if (memberships.length === 0) {
    return [];
  }

  const profiles = must(await supabase
    .from("profiles")
    .select("id, full_name, email")
    .in(
      "id",
      memberships.map((m) => m.user_id),
    ), "profiles");
  const byId = new Map((profiles ?? []).map((p) => [p.id, p]));

  const members = memberships.map((m): Member => {
    const profile = byId.get(m.user_id);
    return {
      userId: m.user_id,
      name: profile?.full_name?.trim() || profile?.email || "משתמש",
      email: profile?.email ?? null,
      role: m.role,
      seatType: m.seat_type,
      status: m.status,
      isAvailable: m.is_available,
      joinedAt: m.created_at,
    };
  });

  return members.sort(
    (a, b) =>
      Number(a.status !== "active") - Number(b.status !== "active") ||
      ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
      a.name.localeCompare(b.name, "he"),
  );
});

export type PendingInvitation = {
  id: string;
  email: string;
  role: MembershipRole;
  expiresAt: string;
  createdAt: string;
};

/** Invitations not yet accepted, revoked or expired. RLS shows them to admins only. */
export async function listPendingInvitations(orgId: string): Promise<PendingInvitation[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("invitations")
    .select("id, email, role, expires_at, created_at")
    .eq("organization_id", orgId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) {
    throw new Error(`invitations query failed: ${errorCode(error)}`);
  }
  return data.map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }));
}

export type TeamSummary = {
  id: string;
  name: string;
  memberCount: number;
  managerNames: string[];
  // PRM-05: the parent team, the place in the tree (0 = a top team) and how many teams sit below it
  parentId: string | null;
  depth: number;
  // the names of the teams above it, top first
  ancestors: string[];
  descendantCount: number;
};

export async function listTeams(orgId: string): Promise<TeamSummary[]> {
  const supabase = await createClient();
  const [teamsResult, membersResult] = await Promise.all([
    supabase.from("teams").select("id, name, parent_team_id").eq("organization_id", orgId).order("name"),
    supabase.from("team_members").select("team_id, user_id, is_manager").eq("organization_id", orgId),
  ]);
  if (teamsResult.error) {
    throw new Error(`teams query failed: ${errorCode(teamsResult.error)}`);
  }
  const rows = must(membersResult, "team_members");
  const managerIds = rows.filter((row) => row.is_manager).map((row) => row.user_id);
  const names = await getUserNames(managerIds);

  // tree order (PRM-05): each team followed by its sub-teams
  const tree = teamTree(teamsResult.data.map((team) => ({ id: team.id, name: team.name, parentId: team.parent_team_id })));
  return tree.map(({ team, depth, ancestors, descendantCount }) => {
    const inTeam = rows.filter((row) => row.team_id === team.id);
    return {
      id: team.id,
      name: team.name,
      memberCount: inTeam.length,
      managerNames: inTeam.filter((row) => row.is_manager).map((row) => names.get(row.user_id) ?? "משתמש"),
      parentId: team.parentId,
      depth,
      ancestors,
      descendantCount,
    };
  });
}

export type TeamDetails = {
  id: string;
  name: string;
  members: Array<{ userId: string; name: string; email: string | null; isManager: boolean; primary: PrimaryTeamState }>;
};

export async function getTeam(orgId: string, teamId: string): Promise<TeamDetails | null> {
  const supabase = await createClient();
  const { data: team, error } = await supabase
    .from("teams")
    .select("id, name")
    .eq("organization_id", orgId)
    .eq("id", teamId)
    .maybeSingle();
  if (error) {
    throw new Error(`team query failed: ${errorCode(error)}`);
  }
  if (!team) {
    return null;
  }
  const rows = must(await supabase
    .from("team_members")
    .select("user_id, is_manager")
    .eq("organization_id", orgId)
    .eq("team_id", teamId), "team_members");
  // every team of these members, to tell which team their records join (CAP-06)
  const memberships = rows.length === 0 ? [] : must(await supabase
    .from("team_members")
    .select("team_id, user_id, is_primary")
    .eq("organization_id", orgId)
    .in("user_id", rows.map((row) => row.user_id)), "team_members");
  const profiles = must(await supabase
    .from("profiles")
    .select("id, full_name, email")
    .in(
      "id",
      (rows ?? []).map((row) => row.user_id),
    ), "profiles");
  const byId = new Map((profiles ?? []).map((p) => [p.id, p]));

  return {
    id: team.id,
    name: team.name,
    members: (rows ?? [])
      .map((row) => {
        const profile = byId.get(row.user_id);
        return {
          userId: row.user_id,
          name: profile?.full_name?.trim() || profile?.email || "משתמש",
          email: profile?.email ?? null,
          isManager: row.is_manager,
          primary: primaryTeamState(memberships, row.user_id, teamId),
        };
      })
      .sort((a, b) => Number(b.isManager) - Number(a.isManager) || a.name.localeCompare(b.name, "he")),
  };
}

/** Members who have two-step verification on. For owners and admins (the database refuses others). */
export async function listMembersWithMfa(orgId: string): Promise<string[]> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("org_members_mfa", { p_org: orgId }), "org_members_mfa");
  return Array.isArray(data) ? data.filter((id): id is string => typeof id === "string") : [];
}
