// APR-01, APR-02, DSC-02, QUO-20: approval rules for quotes and the requests made under them (migration approvals).
// The database decides everything (public.quote_send refuses with hint approval:required); this file names and shapes it.

import { formatMoney } from "@/lib/format";

import type { CreditTarget, SubjectType } from "./paths";

// APR-01 credits (owner (570), (1060) ב; migration credit_approvals): credit_amount, a credit invoice above an amount before VAT
export const APPROVAL_KINDS = ["quote_discount", "quote_amount", "credit_amount"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const APPROVER_KINDS = ["team_manager", "role", "user"] as const;
export type ApproverKind = (typeof APPROVER_KINDS)[number];

export const APPROVER_ROLES = ["owner", "admin", "manager"] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];

/** The senders a rule may bind: owners and admins never need an approval (owner (569) ב); a viewer cannot send. */
export const REQUESTER_ROLES = ["member", "manager"] as const;
export type RequesterRole = (typeof REQUESTER_ROLES)[number];

export const APPROVAL_RULES_MAX = 50;
export const APPROVAL_NOTE_MAX = 500;

export const KIND_LABELS: Record<ApprovalKind, string> = {
  quote_discount: "הנחה בהצעת מחיר",
  quote_amount: "הצעת מחיר גדולה",
  credit_amount: "חשבונית זיכוי",
};

export const REQUESTER_ROLE_LABELS: Record<RequesterRole, string> = {
  member: "עובדים",
  manager: "מנהלים",
};

export const APPROVER_ROLE_LABELS: Record<ApproverRole, string> = {
  owner: "בעלים",
  admin: "מנהל מערכת",
  manager: "מנהל",
};

export const REQUEST_STATUS_LABELS: Record<string, string> = {
  pending: "מחכה לאישור",
  approved: "אושרה",
  declined: "נדחתה",
  withdrawn: "בוטלה",
  voided: "בוטלה: ההצעה השתנתה",
};

export type ApprovalRule = {
  id: string;
  kind: ApprovalKind;
  thresholdBp: number | null;
  thresholdAgorot: number | null;
  requesterRoles: RequesterRole[];
  approverKind: ApproverKind;
  approverRole: ApproverRole | null;
  approverUserId: string | null;
  isActive: boolean;
};

export type ApprovalStep = {
  ruleId: string;
  kind: ApprovalKind;
  thresholdBp: number | null;
  thresholdAgorot: number | null;
  approverKind: ApproverKind;
  approverRole: ApproverRole | null;
  approverUserId: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
};

export type ApprovalRequest = {
  id: string;
  status: string;
  mine: boolean;
  requestedBy: string | null;
  createdAt: string;
  note: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  discountBp: number | null;
  amountAgorot: number | null;
  changed: boolean;
  // ANS-644: the request asks to change a won deal's customer (approval_requests.customer_change)
  customerChange: boolean;
  steps: ApprovalStep[];
};

export type QuoteApprovalState = {
  key: boolean;
  status: string;
  editable: boolean;
  discountBp: number;
  // net before VAT with every optional line ticked (owner (560) ב, review H1)
  amountAgorot: number;
  // a product line is priced below its catalog or price-list price (owner (562) ב)
  belowList: boolean;
  steps: ApprovalStep[];
  needed: boolean;
  approved: boolean;
  canDecide: boolean;
  request: ApprovalRequest | null;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === "string" && (list as readonly string[]).includes(value) ? (value as T) : null;
}

/** One step of a request (a rule's snapshot); null when the shape is not one. */
export function readStep(value: unknown): ApprovalStep | null {
  const row = record(value);
  if (!row) return null;
  const kind = oneOf(APPROVAL_KINDS, row.kind);
  const approverKind = oneOf(APPROVER_KINDS, row.approver_kind);
  const ruleId = text(row.rule_id);
  if (!kind || !approverKind || !ruleId) return null;
  return {
    ruleId,
    kind,
    thresholdBp: num(row.threshold_bp),
    thresholdAgorot: num(row.threshold_agorot),
    approverKind,
    approverRole: oneOf(APPROVER_ROLES, row.approver_role),
    approverUserId: text(row.approver_user_id),
    approvedBy: text(row.approved_by),
    approvedAt: text(row.approved_at),
  };
}

export function readSteps(value: unknown): ApprovalStep[] {
  return Array.isArray(value) ? value.map(readStep).filter((step): step is ApprovalStep => step !== null) : [];
}

function readRequest(value: unknown): ApprovalRequest | null {
  const row = record(value);
  if (!row || typeof row.id !== "string" || typeof row.status !== "string") return null;
  return {
    id: row.id,
    status: row.status,
    mine: row.mine === true,
    requestedBy: text(row.requested_by),
    createdAt: text(row.created_at) ?? "",
    note: text(row.note),
    decidedBy: text(row.decided_by),
    decidedAt: text(row.decided_at),
    decisionNote: text(row.decision_note),
    discountBp: num(row.discount_bp),
    amountAgorot: num(row.amount_agorot),
    changed: row.changed === true,
    customerChange: record(row.customer_change) !== null,
    steps: readSteps(row.steps),
  };
}

/** public.quote_approval_state's answer; null = not for this person (or an answer of another shape). */
export function readQuoteApprovalState(value: unknown): QuoteApprovalState | null {
  const row = record(value);
  if (!row || row.allowed !== true) return null;
  return {
    key: row.key === true,
    status: text(row.status) ?? "",
    editable: row.editable === true,
    discountBp: num(row.discount_bp) ?? 0,
    amountAgorot: num(row.amount_agorot) ?? 0,
    belowList: row.below_list === true,
    steps: readSteps(row.steps),
    needed: row.needed === true,
    approved: row.approved === true,
    canDecide: row.can_decide === true,
    request: readRequest(row.request),
  };
}

export type InboxItem = {
  id: string;
  // the request's subject (owner (572) ב): a quote, an order or a deal
  subjectType: SubjectType;
  subjectId: string;
  // APR-01 credits: which record subjectId is for a credit request
  creditTarget: CreditTarget | null;
  // read under the caller's own RLS (review L1); null = the caller does not read the subject
  title: string | null;
  changed: boolean;
  // ANS-644: a won deal's customer change: the customer asked for, and its name read under the caller's RLS
  customerChange: { contactId: string | null; companyId: string | null; name: string | null } | null;
  requesterName: string | null;
  createdAt: string;
  note: string | null;
  discountBp: number | null;
  amountAgorot: number | null;
  // owner (1062) ג: a credit request's 30-day total of the customer's credits, this one included
  creditTotalAgorot: number | null;
  steps: ApprovalStep[];
};

export type MyRequest = {
  id: string;
  // the request's subject (owner (572) ב): a quote, an order or a deal
  subjectType: SubjectType;
  subjectId: string;
  // APR-01 credits: which record subjectId is for a credit request
  creditTarget: CreditTarget | null;
  // read under the caller's own RLS (review L1); null = the caller does not read the subject
  title: string | null;
  status: string;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string | null;
  discountBp: number | null;
  amountAgorot: number | null;
};

/** ANS-644: approval_requests.customer_change, {contact_id, company_id}; null when the request is not a customer change. */
export function readCustomerChange(value: unknown): { contactId: string | null; companyId: string | null; name: string | null } | null {
  const row = record(value);
  if (!row) return null;
  return { contactId: text(row.contact_id), companyId: text(row.company_id), name: null };
}

function subjectTypeOf(value: unknown): SubjectType {
  return value === "order" || value === "deal" || value === "price_list" || value === "credit" ? value : "quote";
}

/**
 * APR-01 credits: the page a credit request opens: its original document's credit page, else its deal, contact or company.
 * The subject id the inbox answers is that same record (the database's coalesce order).
 */
function creditTargetOf(value: unknown): CreditTarget | null {
  const row = record(value);
  if (!row) return null;
  if (text(row.document_id)) return "document";
  if (text(row.deal_id)) return "deal";
  if (text(row.contact_id)) return "contact";
  if (text(row.company_id)) return "company";
  return null;
}

/** public.approval_inbox's answer; null = not a member. */
export function readInbox(value: unknown): { waiting: InboxItem[]; mine: MyRequest[] } | null {
  const row = record(value);
  if (!row || row.allowed !== true) return null;
  const waiting = (Array.isArray(row.waiting) ? row.waiting : [])
    .map(record)
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.id === "string" && typeof (item.subject_id ?? item.quote_id) === "string")
    .map((item) => ({
      id: item.id as string,
      subjectType: subjectTypeOf(item.subject_type),
      subjectId: (item.subject_id ?? item.quote_id) as string,
      creditTarget: creditTargetOf(item.credit),
      title: null,
      changed: item.changed === true,
      customerChange: readCustomerChange(item.customer_change),
      requesterName: text(item.requester_name),
      createdAt: text(item.created_at) ?? "",
      note: text(item.note),
      discountBp: num(item.discount_bp),
      amountAgorot: num(item.amount_agorot),
      creditTotalAgorot: num(record(item.credit)?.total_agorot),
      steps: readSteps(item.steps),
    }));
  const mine = (Array.isArray(row.mine) ? row.mine : [])
    .map(record)
    .filter((item): item is Record<string, unknown> => item !== null && typeof item.id === "string" && typeof (item.subject_id ?? item.quote_id) === "string")
    .map((item) => ({
      id: item.id as string,
      subjectType: subjectTypeOf(item.subject_type),
      subjectId: (item.subject_id ?? item.quote_id) as string,
      creditTarget: creditTargetOf(item.credit),
      title: null,
      status: text(item.status) ?? "",
      createdAt: text(item.created_at) ?? "",
      decidedAt: text(item.decided_at),
      decisionNote: text(item.decision_note),
      discountBp: num(item.discount_bp),
      amountAgorot: num(item.amount_agorot),
    }));
  return { waiting, mine };
}

/** "12.5%" from basis points (no trailing zeros). */
export function percentText(bp: number): string {
  const value = Math.round(bp) / 100;
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/0+$/, "")}%`;
}

/** Percent typed by a person (e.g. "10" or "12.5") as basis points 0..9999, or null. */
export function parsePercent(raw: string): number | null {
  const value = raw.trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return null;
  const bp = Math.round(Number(value) * 100);
  return bp >= 0 && bp <= 9999 ? bp : null;
}

/** Shekels typed by a person ("5000" or "5,000.50") as agorot 0..1e12, or null. */
export function parseShekels(raw: string): number | null {
  const value = raw.trim().replace(/,/g, "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) return null;
  const agorot = Math.round(Number(value) * 100);
  return agorot >= 0 && agorot <= 1_000_000_000_000 ? agorot : null;
}

/** When the rule asks: "הנחה כוללת מעל 10%" / "סכום ההצעה מעל ₪5,000 (לפני מע"מ)" (owner (560) ב). */
export function ruleConditionText(rule: { kind: ApprovalKind; thresholdBp: number | null; thresholdAgorot: number | null }): string {
  if (rule.kind === "quote_discount") return `הנחה כוללת מעל ${percentText(rule.thresholdBp ?? 0)}`;
  if (rule.kind === "credit_amount") {
    return (rule.thresholdAgorot ?? 0) === 0
      ? "כל חשבונית זיכוי"
      : `זיכוי מעל ${formatMoney(rule.thresholdAgorot ?? 0)} (לפני מע"מ), כולל זיכויים קודמים של אותו לקוח ב-30 הימים האחרונים`;
  }
  return `סכום ההצעה מעל ${formatMoney(rule.thresholdAgorot ?? 0)} (לפני מע"מ)`;
}

/** Who approves: "מנהל הצוות" / "בעל תפקיד: מנהל מערכת" / the user's name. */
export function approverText(
  step: { approverKind: ApproverKind; approverRole: ApproverRole | null; approverUserId: string | null },
  names: Map<string, string>,
): string {
  if (step.approverKind === "team_manager") return "מנהל הצוות";
  if (step.approverKind === "role") return `${APPROVER_ROLE_LABELS[step.approverRole ?? "admin"]}`;
  return step.approverUserId ? (names.get(step.approverUserId) ?? "משתמש שאינו פעיל") : "משתמש שאינו פעיל";
}

/** "עובדים ומנהלים" */
export function requesterRolesText(roles: RequesterRole[]): string {
  const labels = REQUESTER_ROLES.filter((role) => roles.includes(role)).map((role) => REQUESTER_ROLE_LABELS[role]);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} ו${labels[labels.length - 1]}`;
}
