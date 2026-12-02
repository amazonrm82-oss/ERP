import type { MembershipRole } from "@/lib/database.types";

// PRM-04: one rule of one pipeline (migration pipeline_access). A pipeline with no rule is open as before; with a rule,
// only the members it names (by user, by built-in role or by custom role) see its deals, and only 'edit' changes them.
// Owners and admins are never narrowed.

export const ACCESS_LEVELS = ["view", "edit"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
export const ACCESS_LEVEL_LABELS: Record<AccessLevel, string> = { view: "צפייה בלבד", edit: "צפייה ועריכה" };

export const ACCESS_ROLES = ["manager", "member", "viewer"] as const satisfies readonly MembershipRole[];

export type PipelineAccessRule = {
  id: string;
  pipelineId: string;
  subjectKind: "role" | "custom_role" | "user";
  role: MembershipRole | null;
  customRoleId: string | null;
  userId: string | null;
  level: AccessLevel;
};

/** The subject picker's value: "role:member", "custom:<id>" or "user:<id>". */
export function parseSubject(raw: string): { subject_kind: "role" | "custom_role" | "user"; role?: MembershipRole; custom_role_id?: string; user_id?: string } | null {
  const [kind, value] = raw.split(":", 2);
  if (!value) return null;
  if (kind === "role" && (ACCESS_ROLES as readonly string[]).includes(value)) return { subject_kind: "role", role: value as MembershipRole };
  if (!/^[0-9a-f-]{36}$/i.test(value)) return null;
  if (kind === "custom") return { subject_kind: "custom_role", custom_role_id: value };
  if (kind === "user") return { subject_kind: "user", user_id: value };
  return null;
}
