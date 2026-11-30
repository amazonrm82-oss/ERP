// PRM-05: the team tree. A team may sit under a parent team ("צוות אב"); a manager of a team sees
// and edits the records of every team below it (app.manages_team). Pure, so it is unit-tested.
// The database is the judge (trigger teams_parent_tree); this only decides what the screens offer.

/** The deepest tree the database accepts (teams_parent_tree, migration _team_hierarchy.sql). */
export const TEAM_MAX_DEPTH = 5;

export type TeamNode = { id: string; name: string; parentId: string | null };

export type TreeEntry<T extends TeamNode> = {
  team: T;
  // 0 = a top team
  depth: number;
  // the names from the top team down to this one's parent
  ancestors: string[];
  // every team below this one, at any depth
  descendantCount: number;
};

function byName(a: TeamNode, b: TeamNode): number {
  return a.name.localeCompare(b.name, "he") || a.id.localeCompare(b.id);
}

/**
 * The teams in tree order: each top team (sorted by name) followed by its sub-teams, depth first.
 * A team whose parent is missing counts as a top team; a team caught in a loop (stray data the
 * database would refuse today) is shown once, at the top. Every team appears exactly once.
 */
export function teamTree<T extends TeamNode>(teams: T[]): Array<TreeEntry<T>> {
  const ids = new Set(teams.map((team) => team.id));
  const children = new Map<string, T[]>();
  for (const team of teams) {
    if (team.parentId !== null && team.parentId !== team.id && ids.has(team.parentId)) {
      const list = children.get(team.parentId) ?? [];
      list.push(team);
      children.set(team.parentId, list);
    }
  }
  for (const list of children.values()) list.sort(byName);

  const result: Array<TreeEntry<T>> = [];
  const placed = new Set<string>();
  const visit = (team: T, depth: number, ancestors: string[]): number => {
    placed.add(team.id);
    const entry: TreeEntry<T> = { team, depth, ancestors, descendantCount: 0 };
    result.push(entry);
    let below = 0;
    for (const child of children.get(team.id) ?? []) {
      if (placed.has(child.id)) continue;
      below += 1 + visit(child, depth + 1, [...ancestors, team.name]);
    }
    entry.descendantCount = below;
    return below;
  };
  const roots = teams.filter((team) => team.parentId === null || team.parentId === team.id || !ids.has(team.parentId)).sort(byName);
  for (const root of roots) visit(root, 0, []);
  // loops: no top team reaches them
  for (const team of [...teams].sort(byName)) {
    if (!placed.has(team.id)) visit(team, 0, []);
  }
  return result;
}

/** The ids of every team below `teamId`, at any depth (not the team itself). */
export function teamDescendants(teamId: string, teams: TeamNode[]): Set<string> {
  const found = new Set<string>();
  let frontier = [teamId];
  while (frontier.length > 0) {
    const next = teams.filter((team) => team.parentId !== null && frontier.includes(team.parentId) && team.id !== teamId && !found.has(team.id));
    for (const team of next) found.add(team.id);
    frontier = next.map((team) => team.id);
  }
  return found;
}

/**
 * PRM-05 (owner's answer 549 ב): what a list's team filter matches: the team picked and every team below it.
 * An id that is not one of the business's teams matches only itself (so the filter still finds nothing).
 */
export function teamFilterIds(teamId: string, teams: TeamNode[]): string[] {
  return [teamId, ...[...teamDescendants(teamId, teams)].sort()];
}

/** Levels from the top team to this one (1 = a top team); a loop stops the count. */
function levelOf(teamId: string, teams: TeamNode[]): number {
  const parentOf = new Map(teams.map((team) => [team.id, team.parentId]));
  const seen = new Set<string>();
  let level = 0;
  let at: string | null | undefined = teamId;
  while (at && !seen.has(at) && parentOf.has(at)) {
    seen.add(at);
    level += 1;
    at = parentOf.get(at);
  }
  return level;
}

/** Levels of the team's own subtree (1 = no sub-teams). */
function heightOf(teamId: string, teams: TeamNode[]): number {
  let height = 1;
  let frontier = [teamId];
  const seen = new Set([teamId]);
  while (frontier.length > 0) {
    const next = teams.filter((team) => team.parentId !== null && frontier.includes(team.parentId) && !seen.has(team.id));
    if (next.length === 0) break;
    for (const team of next) seen.add(team.id);
    height += 1;
    frontier = next.map((team) => team.id);
  }
  return height;
}

/**
 * The teams that may be picked as the parent of `teamId` (null = a new team): never the team
 * itself or one of its sub-teams (a cycle), and only where the tree stays within TEAM_MAX_DEPTH.
 * The current parent is always offered, so saving the form unchanged never fails.
 */
export function parentChoices<T extends TeamNode>(teamId: string | null, teams: T[]): T[] {
  const below = teamId ? teamDescendants(teamId, teams) : new Set<string>();
  const height = teamId ? heightOf(teamId, teams) : 1;
  const current = teamId ? (teams.find((team) => team.id === teamId)?.parentId ?? null) : null;
  return teamTree(teams)
    .map((entry) => entry.team)
    .filter(
      (team) =>
        team.id === current ||
        (team.id !== teamId && !below.has(team.id) && levelOf(team.id, teams) + height <= TEAM_MAX_DEPTH),
    );
}

// whole class names, so Tailwind finds them; a sub-team row is indented from the start side with a line
const INDENT = ["", "ms-3 border-s-2 border-line ps-3", "ms-6 border-s-2 border-line ps-3", "ms-9 border-s-2 border-line ps-3", "ms-12 border-s-2 border-line ps-3"];

/** The start-side indent of a row at this depth in the tree (deeper rows keep the deepest indent). */
export function treeIndent(depth: number): string {
  return INDENT[Math.max(0, Math.min(depth, INDENT.length - 1))];
}

/** "תת-צוות אחד" / "3 תתי-צוותים". */
export function subTeamsText(count: number): string {
  return count === 1 ? "תת-צוות אחד" : `${count} תתי-צוותים`;
}

/**
 * The line under a team's row where its records or goals are counted with the teams below it (goals grid):
 * "צוות", "צוות, כולל תתי-צוותים", "תת-צוות של אזור צפון" or "תת-צוות של אזור צפון, כולל תתי-צוותים".
 */
export function teamGoalHint(team: { ancestors: string[]; descendantCount: number }): string {
  const parent = team.ancestors[team.ancestors.length - 1];
  const head = parent === undefined ? "צוות" : `תת-צוות של ${parent}`;
  return team.descendantCount > 0 ? `${head}, כולל תתי-צוותים` : head;
}

/**
 * A team's option in a filter that also matches the teams below it: the path from the top, and
 * "(כולל תתי-צוותים)" when there are any. "אזור צפון › חיפה (כולל תתי-צוותים)".
 */
export function teamFilterLabel(team: { name: string; ancestors: string[]; descendantCount: number }): string {
  const path = [...team.ancestors, team.name].join(" › ");
  return team.descendantCount > 0 ? `${path} (כולל תתי-צוותים)` : path;
}

/**
 * The options of a team filter that offers only some teams (`shown`, e.g. the calendar's by visibility), in the
 * tree order of every team (`all`), each labelled by teamFilterLabel. The path and the sub-team count come from
 * the whole tree, since picking a team matches every team below it.
 */
export function visibleTeamOptions(shown: Array<{ id: string }>, all: TeamNode[]): Array<{ id: string; label: string }> {
  const ids = new Set(shown.map((team) => team.id));
  return teamTree(all)
    .filter((entry) => ids.has(entry.team.id))
    .map((entry) => ({ id: entry.team.id, label: teamFilterLabel({ name: entry.team.name, ancestors: entry.ancestors, descendantCount: entry.descendantCount }) }));
}

/** "אזור צפון › חיפה": the team's name after the names above it, for pickers and filters. */
export function teamPathLabel(teamId: string, teams: TeamNode[]): string {
  const entry = teamTree(teams).find((item) => item.team.id === teamId);
  if (!entry) return "";
  return [...entry.ancestors, entry.team.name].join(" › ");
}

/** Every team as { id, label } in tree order, the label carrying the names above it. */
export function teamPathOptions(teams: TeamNode[]): Array<{ id: string; label: string }> {
  return teamTree(teams).map((entry) => ({ id: entry.team.id, label: [...entry.ancestors, entry.team.name].join(" › ") }));
}
