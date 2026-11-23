// DOC-11 / DOC-12: what the screens show of the provider's documents sync. Pure: no database, no session.

export type SyncPullState = {
  status: "open" | "done" | "failed";
  at: string;
  recorded: number;
  toAssign: number;
  errorCode: string | null;
  // the "to assign" list is full: the pull waits where it is and continues once there is room
  paused: boolean;
  // provider documents too malformed to take (counted and logged by the provider's id only)
  invalid: number;
};

export type SyncImportState = SyncPullState & { from: string; to: string; fetched: number; skipped: number };

export type SyncStatus = {
  allowed: boolean;
  lastPull: SyncPullState | null;
  import: SyncImportState | null;
  openInbox: number;
};

export const NO_SYNC: SyncStatus = { allowed: false, lastPull: null, import: null, openInbox: 0 };

/** DOC-12: the history period an owner or admin may pick (months back from the day before the connection), and the default. */
export const IMPORT_MONTHS_MIN = 1;
export const IMPORT_MONTHS_MAX = 84;
export const IMPORT_MONTHS_DEFAULT = 12;
export const IMPORT_MONTH_CHOICES = [3, 6, 12, 24, 36, 84] as const;

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const text = (value: unknown) => (typeof value === "string" ? value : null);
const isStatus = (value: unknown): value is SyncPullState["status"] => value === "open" || value === "done" || value === "failed";

function pullState(value: unknown): SyncPullState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!isStatus(row.status) || typeof row.at !== "string") return null;
  return {
    status: row.status,
    at: row.at,
    recorded: num(row.recorded),
    toAssign: num(row.to_assign),
    errorCode: text(row.error_code),
    paused: row.paused === true,
    invalid: num(row.invalid),
  };
}

/** public.invoice_documents_sync_status's answer; anything malformed reads as "nothing to show". */
export function parseSyncStatus(value: unknown): SyncStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) return NO_SYNC;
  const row = value as Record<string, unknown>;
  if (row.allowed !== true) return NO_SYNC;
  const last = pullState(row.last_pull);
  const importBase = pullState(row.import);
  const raw = row.import && typeof row.import === "object" && !Array.isArray(row.import) ? (row.import as Record<string, unknown>) : {};
  return {
    allowed: true,
    lastPull: last,
    import:
      importBase && typeof raw.from === "string" && typeof raw.to === "string"
        ? { ...importBase, from: raw.from, to: raw.to, fetched: num(raw.fetched), skipped: num(raw.skipped) }
        : null,
    openInbox: num(row.open_inbox),
  };
}

/** DOC-12: whether the history import may be started (none yet for this provider, or the last one failed). */
export function canStartImport(status: SyncStatus): boolean {
  return status.allowed && (status.import === null || status.import.status === "failed");
}

/** Why a pull ended without finishing, in plain Hebrew (codes of the claim and the record). */
export function syncErrorText(code: string | null): string | null {
  if (code === null) return null;
  switch (code) {
    case "job_ended":
    case "stale":
      return "הקליטה נעצרה באמצע. הסנכרון הבא ימשיך מעצמו; את קליטת המסמכים הקודמים אפשר להתחיל שוב.";
    case "invoice:not_connected":
    case "provider_changed":
      return "העסק כבר לא מחובר לאותו ספק.";
    case "invoice:provider":
      return "הספק לא זמין כרגע.";
    case "org_not_writable":
      return "העסק במצב קריאה בלבד.";
    case "feature:documents":
      return "החבילה לא כוללת מסמכים.";
    default:
      return code.startsWith("auth") ? "הספק לא קיבל את פרטי החיבור." : "לא הצלחנו לקבל את המסמכים מהספק.";
  }
}

/** The summary line of a pull or an import. */
export function pullSummaryText(state: SyncPullState): string {
  const invalid = state.invalid > 0 ? ` ${state.invalid} מסמכים לא נקלטו כי הספק מסר אותם לא שלמים.` : "";
  if (state.status === "open" && state.paused) {
    return `נעצר: רשימת המסמכים לשיוך מלאה. אחרי שתשייכו מסמכים או תסירו אותם מהרשימה, הקליטה תמשיך מאותו מקום.${invalid}`;
  }
  if (state.status === "open") return `בתהליך: המסמכים נקלטים ברקע${state.recorded > 0 ? ` (נקלטו עד עכשיו ${state.recorded})` : ""}.${invalid}`;
  const counts = `נקלטו ${state.recorded} מסמכים${state.toAssign > 0 ? `, ${state.toAssign} מחכים לשיוך` : ""}.${invalid}`;
  if (state.status === "failed") return `נעצר. ${counts} ${syncErrorText(state.errorCode) ?? ""}`.trim();
  return [counts, syncErrorText(state.errorCode)].filter(Boolean).join(" ");
}

export type InboxItem = {
  id: string;
  docType: string;
  number: string;
  date: string;
  amountAgorot: number;
  customerName: string | null;
  customerTaxId: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
};

/** The customer details of an inbox row, one line, for a person to recognise who it is ("" when the provider gave none). */
export function inboxCustomerLine(item: Pick<InboxItem, "customerName" | "customerTaxId" | "customerEmail" | "customerPhone">): string {
  return [item.customerName, item.customerTaxId ? `ע.מ./ח.פ. ${item.customerTaxId}` : null, item.customerEmail, item.customerPhone]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join(" · ");
}
