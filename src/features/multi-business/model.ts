// CHN-06: one screen for a person in several businesses (owner (951) ב: every business they are an active member of, in
// any role; an accountant's access through CHN-03's grant is not a membership, so such businesses are not listed here):
// the notices, tasks and money waiting of each business, each computed separately with
// their own rights there (their own session and role; no function reads across businesses) and shown on its own card,
// never added up across businesses. Pure parts, so the unit test uses them.

/** At most this many businesses are read on one screen (the oldest memberships first). */
export const OVERVIEW_MAX_BUSINESSES = 20;

export type OrgSummary = {
  orgId: string;
  name: string;
  role: string;
  // null = that part could not be read (the card says so; the others still show)
  unread: number | null;
  tasks: { due: number; overdue: number } | null;
  money: { total: number | null; parts: Array<{ part: "owed" | "to_close"; amount: number; mark: string | null }> } | null;
};

type Membership = { id: string; name: string; role: string };

/** The businesses the screen covers: every business the person is an active member of and may open now (closed ones left
 * out; owner (951) ב), at most 20. */
export function overviewBusinesses(memberships: readonly Membership[], closedIds: readonly string[]): Membership[] {
  const closed = new Set(closedIds);
  return memberships.filter((m) => !closed.has(m.id)).slice(0, OVERVIEW_MAX_BUSINESSES);
}

/** The screen is offered to someone who may open at least two businesses (any role). */
export function overviewOffered(memberships: readonly Membership[], closedIds: readonly string[]): boolean {
  const closed = new Set(closedIds);
  return memberships.filter((m) => !closed.has(m.id)).length >= 2;
}

export const OVERVIEW_ROLE_LABELS: Record<string, string> = {
  owner: "בעלים",
  admin: "מנהל/ת מערכת",
  manager: "מנהל/ת צוות",
  member: "חבר/ת צוות",
  viewer: "צפייה בלבד",
};

/**
 * What a card reads in a business, by the person's role there, as the business's own screens read it: a viewer holds no
 * tasks of their own, so the card has no task part; money waiting is the person's own records for a member (the money
 * screen's default for a member) and their whole view for anyone else. Every part is read under the business's RLS.
 */
export function overviewParts(role: string): { tasks: boolean; moneyOwner: "me" | "all" } {
  return { tasks: role !== "viewer", moneyOwner: role === "member" ? "me" : "all" };
}

export const MONEY_PART_TEXT = { owed: "חייבים לעסק", to_close: "עוד לסגור" } as const;

/** At most this many businesses are summed up at the same time (each runs public.report_money_waiting). */
export const OVERVIEW_CONCURRENCY = 4;

/** Runs `work` over the items with at most `limit` running at once; the answers keep the items' order. */
export async function mapLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, runner));
  return out;
}
