// CHN-06: one screen for an owner of several businesses: the notices, tasks and money waiting of each of their businesses,
// each computed separately with their own rights there (their own session; no function reads across businesses) and
// shown on its own card, never added up across businesses. Pure parts, so the unit test uses them.

/** At most this many businesses are read on one screen (the oldest memberships first). */
export const OVERVIEW_MAX_BUSINESSES = 20;

export type OrgSummary = {
  orgId: string;
  name: string;
  // null = that part could not be read (the card says so; the others still show)
  unread: number | null;
  tasks: { due: number; overdue: number } | null;
  money: { total: number | null; parts: Array<{ part: "owed" | "to_close"; amount: number; mark: string | null }> } | null;
};

type Membership = { id: string; name: string; role: string };

/** The businesses the screen covers: those the person owns and may open now (closed ones left out), at most 20. */
export function overviewBusinesses(memberships: readonly Membership[], closedIds: readonly string[]): Membership[] {
  const closed = new Set(closedIds);
  return memberships.filter((m) => m.role === "owner" && !closed.has(m.id)).slice(0, OVERVIEW_MAX_BUSINESSES);
}

/** The screen is offered to someone who owns at least two businesses they may open. */
export function overviewOffered(memberships: readonly Membership[], closedIds: readonly string[]): boolean {
  const closed = new Set(closedIds);
  return memberships.filter((m) => m.role === "owner" && !closed.has(m.id)).length >= 2;
}

export const MONEY_PART_TEXT = { owed: "חייבים לעסק", to_close: "עוד לסגור" } as const;
