// PRK-05: the pure parts of the privacy report, unit-tested.

/** How long without signing in counts as "a long time" on the report and in the monthly notice. */
export const INACTIVE_DAYS = 60;
/** The period of the exports the report counts. */
export const EXPORT_DAYS = 30;

export type InactiveMember = { userId: string; lastSignInAt: string | null };

/** public.privacy_report_inactive_members' answer, strictly. */
export function parseInactiveMembers(value: unknown): InactiveMember[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return [];
    const item = row as Record<string, unknown>;
    if (typeof item.user_id !== "string") return [];
    return [{ userId: item.user_id, lastSignInAt: typeof item.last_sign_in_at === "string" ? item.last_sign_in_at : null }];
  });
}

/** The active members who have no second sign-in step, in the members' order. */
export function membersWithoutSecondStep<T extends { userId: string; status: string }>(members: readonly T[], withMfa: readonly string[]): T[] {
  const set = new Set(withMfa);
  return members.filter((m) => m.status === "active" && !set.has(m.userId));
}
