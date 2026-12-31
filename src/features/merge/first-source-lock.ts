// SEG-02 / DQL-04 with CAP-02 (021997): which merge rows a caller may not take from the duplicate, because
// app.merge_pick_check would refuse the pick with lead:first_source_locked / contact:first_source_locked. The screen shows
// them read-only, keeping the kept record's value. Owners and admins keep the free choice. No server-only imports here.

import { btrimSpaces, campaignBlockKey } from "./campaign-block";
import type { MergeType } from "./fields";

type Row = Record<string, unknown>;

/** = app.first_source_empty(source_id, campaign, utm): no source, no campaign, no utm key but `extra`. */
export function firstSourceEmpty(r: Row): boolean {
  const campaign = typeof r.campaign === "string" ? btrimSpaces(r.campaign) : "";
  const utm = r.utm && typeof r.utm === "object" && !Array.isArray(r.utm) ? Object.keys(r.utm as Row).filter((k) => k !== "extra") : [];
  return (r.source_id === null || r.source_id === undefined) && campaign === "" && utm.length === 0;
}

/** The merge keys locked for this caller: they stay the kept record's. */
export function lockedMergeKeys(type: MergeType, keep: Row, dup: Row, isAdmin: boolean): string[] {
  if (isAdmin || type === "company") return [];
  if (!firstSourceEmpty(keep)) return ["source_id", "campaign"];
  // a non-admin's pick never wipes the kept record's campaign block with an empty one (owner 1126 ב: contacts too)
  return campaignBlockKey(dup) === null && campaignBlockKey(keep) !== null ? ["campaign"] : [];
}

/**
 * The starting choice of one merge row. A locked key keeps the kept record's value and cannot be changed; otherwise an
 * empty field on the kept record takes the duplicate's value by default.
 */
export function mergeChoice(key: string, keepValue: string | null, locked: readonly string[]): { choice: "keep" | "merge"; readOnly: boolean } {
  if (locked.includes(key)) return { choice: "keep", readOnly: true };
  return { choice: keepValue === null ? "merge" : "keep", readOnly: false };
}
