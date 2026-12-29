// 1045 (owner): the search box of the settings page and of the settings side list. The same matching as the command
// palette (REC-09, command-match.ts): every typed word must start a word of the section's label, its group's name or its
// description (one attached Hebrew letter allowed). Client-safe: no server code here.

import { commandRank } from "@/features/search/command-match";

type Section = { href: string; label: string; description: string };

/** Whether a settings section matches the typed text (label, group name, then description). */
export function settingsSectionMatches(section: Section, groupLabel: string, query: string): boolean {
  return commandRank({ key: section.href, group: "settings", label: section.label, hint: section.description, href: section.href, keywords: [groupLabel] }, query) !== null;
}

/**
 * The groups with only their matching sections, groups left empty dropped, the list's own order kept. An empty query
 * (or one that folds to nothing) keeps every group as is.
 */
export function filterSettingsGroups<T extends Section, G extends { label: string; sections: T[] }>(groups: G[], query: string): G[] {
  if (!query.trim()) return groups;
  return groups
    .map((group) => ({ ...group, sections: group.sections.filter((section) => settingsSectionMatches(section, group.label, query)) }))
    .filter((group) => group.sections.length > 0);
}

/** The words under an empty result, and the count a screen reader hears. */
export function settingsNoMatchText(query: string): string {
  return `אין הגדרה שמתאימה ל"${query.trim()}"`;
}

export function settingsMatchCountText(count: number): string {
  return count === 1 ? "נמצאה הגדרה אחת" : `נמצאו ${count} הגדרות`;
}
