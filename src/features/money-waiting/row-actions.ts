// MNY-02: the action of a row of "כסף שמחכה". In wave 2: create a task, hand the record to a
// rep, or open WhatsApp with a template. Wave 3: a debt row also offers a collection reminder or a payment link.
// Pure, so unit tests and client code can use it.

export type RowAction = "assign" | "whatsapp" | "task" | "collect";

export const ROW_ACTION_LABELS: Record<RowAction, string> = {
  assign: "הקצאה לנציג",
  whatsapp: "WhatsApp",
  task: "משימה",
  collect: "שליחת תזכורת או קישור תשלום",
};

/** What a debt row's "שליחת תזכורת או קישור תשלום" can do for this person (hints: the database decides). */
export type CollectTools = {
  // COL-04's WhatsApp reminder by the collection template: the plan keys and whoever records payments
  reminder: boolean;
  // LNK-02's payment link: a payment provider, the plan keys and whoever records payments, in a writable business
  link: boolean;
};

/**
 * The actions a row offers, the one that fits best first: a record with no owner is handed to a
 * rep first; a debt the person can remind about or ask payment for gets that window; a lead with a phone gets a WhatsApp
 * message (it has not been answered), and so does an overdue debt's customer (a reminder); otherwise a
 * task for the next step. Only what the user may do (hints: the database decides).
 */
export function rowActions(row: {
  kind: "lead" | "deal" | "contact" | "company";
  ownerId: string | null;
  // a usable WhatsApp number (the lead's, or the deal's contact's)
  phoneE164: string | null;
  canWrite: boolean;
  // may hand the record to someone else (managers and up who may edit it)
  canReassign: boolean;
  // MNY-01 debts: the customer owes money already, so a message comes first when there is a number
  reminder?: boolean;
  // MNY-02 (wave 3): a debt row's reminder and payment link; the collection reminder replaces the plain WhatsApp button
  collect?: CollectTools;
}): RowAction[] {
  if (!row.canWrite) return [];
  const collect = row.collect && (row.collect.reminder || row.collect.link);
  const available: RowAction[] = ["task"];
  if (collect) available.push("collect");
  if (row.phoneE164 && !row.collect?.reminder) available.push("whatsapp");
  if (row.canReassign) available.push("assign");

  let first: RowAction;
  if (row.ownerId === null && row.canReassign) first = "assign";
  else if (collect) first = "collect";
  else if ((row.kind === "lead" || row.reminder) && row.phoneE164) first = "whatsapp";
  else first = "task";
  return [first, ...available.filter((action) => action !== first)];
}
