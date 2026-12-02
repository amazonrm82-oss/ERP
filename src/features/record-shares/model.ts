// REC-12: sharing one record with one member (migration record_shares; owner (584) ב, (585) א, (586) ב, (587) ב).

export const SHARE_KINDS = ["lead", "contact", "company", "deal"] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];
export const SHARE_COLUMN: Record<ShareKind, "lead_id" | "contact_id" | "company_id" | "deal_id"> = {
  lead: "lead_id",
  contact: "contact_id",
  company: "company_id",
  deal: "deal_id",
};

export const SHARE_LEVELS = ["view", "edit"] as const;
export type ShareLevel = (typeof SHARE_LEVELS)[number];
export const SHARE_LEVEL_LABELS: Record<ShareLevel, string> = { view: "צפייה", edit: "עריכה (בלי מחיקה ובלי החלפת אחראי)" };

export type RecordShare = { id: string; userId: string; name: string; level: ShareLevel; endsOn: string | null };

export function isShareKind(value: string): value is ShareKind {
  return (SHARE_KINDS as readonly string[]).includes(value);
}

/** A day as YYYY-MM-DD, or empty = no end. */
export function readEndsOn(raw: FormDataEntryValue | null): { ok: true; value: string | null } | { ok: false } {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "") return { ok: true, value: null };
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? { ok: true, value } : { ok: false };
}
