// CAP-02 / ADS-01 (021997): the merge screen's row for a lead's campaign block. The block is merged as one pick
// (LEAD_CAMPAIGN_BLOCK); the row shows it as the lead card shows it, and is offered whenever any column of it differs,
// also when the card's short lines happen to read the same. No server-only imports here.

import { attributionRows } from "@/features/intake/attribution";

import { CAMPAIGN_ONLY_LABEL, CAMPAIGN_VISIT_LABEL, LEAD_CAMPAIGN_BLOCK } from "./fields";

type Row = Record<string, unknown>;

/**
 * = Postgres btrim(text): only the space character (U+0020) is trimmed, never tabs, new lines or other white space, so
 * the screen judges a value empty, and two values equal, exactly as app.merge_pick_check and app.first_source_empty do.
 */
export function btrimSpaces(value: string): string {
  return value.replace(/^ +| +$/g, "");
}

const text = (v: unknown): string | null => (typeof v === "string" && btrimSpaces(v) !== "" ? v : null);

/** The lead's utm as the block compares it: not an object = {}, an empty or null `extra` dropped (as merge_pick_check). */
function blockUtm(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const utm = { ...(value as Row) };
  const extra = utm.extra;
  if (extra === null || extra === undefined || (typeof extra === "object" && !Array.isArray(extra) && Object.keys(extra).length === 0)) {
    delete utm.extra;
  }
  return utm;
}

/**
 * The block as a stable string for comparing two leads; null when the lead has none of it. Texts trimmed and empty = null,
 * the utm by blockUtm(): the same normalization app.merge_pick_check compares (021997).
 */
export function campaignBlockKey(r: Row): string | null {
  const utm = blockUtm(r.utm);
  const parts: Record<string, unknown> = {};
  let any = false;
  for (const key of LEAD_CAMPAIGN_BLOCK) {
    if (key === "utm") {
      if (Object.keys(utm).length > 0) any = true;
      parts.utm = sortKeys(utm);
    } else {
      const raw = text(r[key]);
      const value = raw === null ? null : btrimSpaces(raw);
      if (value !== null) any = true;
      parts[key] = value;
    }
  }
  return any ? JSON.stringify(parts) : null;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as Row).sort().map((k) => [k, sortKeys((value as Row)[k])]));
  }
  return value;
}

/** What the merge screen shows for the block: the lead card's lines, one after another; null when empty. */
export function campaignBlockText(r: Row): string | null {
  if (campaignBlockKey(r) === null) return null;
  const rows = attributionRows({
    campaign: text(r.campaign),
    utm: r.utm,
    referrer_url: text(r.referrer_url),
    landing_url: text(r.landing_url),
    gclid: text(r.gclid),
    fbclid: text(r.fbclid),
    ctwa_clid: text(r.ctwa_clid),
    // the lead's id at Meta is its identity there, not part of the block (it stays the kept lead's)
    meta_lead_id: null,
  });
  return rows.length > 0 ? rows.map((row) => `${row.label}: ${row.value}`).join(" · ") : MORE_DETAILS;
}

/** Added to the duplicate's text when the two blocks differ but read the same in short. */
export const MORE_DETAILS = "פרטים נוספים שונים";

/** The two texts of the row: the duplicate's gets MORE_DETAILS when only details the short lines hide differ. */
export function campaignBlockTexts(keep: Row, dup: Row): [string | null, string | null] {
  const keepText = campaignBlockText(keep);
  let dupText = campaignBlockText(dup);
  if (dupText !== null && dupText === keepText && campaignBlockKey(dup) !== campaignBlockKey(keep)) {
    dupText = `${dupText} · ${MORE_DETAILS}`;
  }
  return [keepText, dupText];
}

// the visit part of the block: what the intake saw of the visit itself, beside the campaign name and UTM
const VISIT_KEYS = ["landing_url", "referrer_url", "gclid", "fbclid", "ctwa_clid"] as const;

/** Whether a lead carries any visit data (texts trimmed). */
export function hasVisitData(r: Row): boolean {
  return VISIT_KEYS.some((key) => text(r[key]) !== null);
}

/**
 * Owner 1122: the merge row's label from both leads: "פרטי הקמפיין והביקור", or "קמפיין" when neither lead carries visit
 * data (only a campaign name or UTM). The row's key stays `campaign` (test 61).
 */
export function campaignBlockLabel(keep: Row, dup: Row): string {
  return hasVisitData(keep) || hasVisitData(dup) ? CAMPAIGN_VISIT_LABEL : CAMPAIGN_ONLY_LABEL;
}
