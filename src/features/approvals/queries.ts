import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  APPROVAL_KINDS,
  APPROVER_KINDS,
  APPROVER_ROLES,
  REQUESTER_ROLES,
  readInbox,
  readQuoteApprovalState,
  type ApprovalRule,
  type InboxItem,
  type MyRequest,
  type QuoteApprovalState,
  type RequesterRole,
} from "./model";
import type { CreditTarget, SubjectType } from "./paths";

const is = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/** APR-01: the business's approval rules (every member reads them; RLS decides), the oldest first. */
export async function listApprovalRules(orgId: string): Promise<ApprovalRule[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("approval_rules")
        .select("id, kind, threshold_bp, threshold_agorot, requester_roles, approver_kind, approver_role, approver_user_id, is_active")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      "approval rules",
    ) ?? [];
  return rows
    .filter((row) => is(APPROVAL_KINDS, row.kind) && is(APPROVER_KINDS, row.approver_kind))
    .map((row) => ({
      id: row.id,
      kind: row.kind as ApprovalRule["kind"],
      thresholdBp: row.threshold_bp,
      thresholdAgorot: row.threshold_agorot,
      requesterRoles: (row.requester_roles ?? []).filter((role): role is RequesterRole => is(REQUESTER_ROLES, role)),
      approverKind: row.approver_kind as ApprovalRule["approverKind"],
      approverRole: is(APPROVER_ROLES, row.approver_role) ? row.approver_role : null,
      approverUserId: row.approver_user_id,
      isActive: row.is_active,
    }));
}

/**
 * APR-02: what the quote screen shows about approvals; null when the caller has nothing to do with it (or the read
 * failed: the card is left out, the database still refuses an unapproved send).
 */
export async function getQuoteApprovalState(orgId: string, quoteId: string): Promise<QuoteApprovalState | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("quote_approval_state", { p_org: orgId, p_quote: quoteId });
  if (error) return null;
  return readQuoteApprovalState(data);
}

/** APR-02: the requests waiting for the caller's decision, and the caller's own of the last 30 days. */
export async function getApprovalInbox(orgId: string): Promise<{ waiting: InboxItem[]; mine: MyRequest[] }> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("approval_inbox", { p_org: orgId }), "approval_inbox");
  const inbox = readInbox(data) ?? { waiting: [], mine: [] };
  if (inbox.waiting.length === 0 && inbox.mine.length === 0) return inbox;
  // review L1: the function answers no title; the titles come from the subjects the caller reads under their own RLS
  const all = [...inbox.waiting, ...inbox.mine];
  const ids = (type: SubjectType) => [...new Set(all.filter((item) => item.subjectType === type).map((item) => item.subjectId))];
  const titles = new Map<string, string>();
  const quoteIds = ids("quote");
  if (quoteIds.length > 0) {
    const rows = must(await supabase.from("quotes").select("id, title").eq("organization_id", orgId).in("id", quoteIds), "approval quote titles") ?? [];
    for (const row of rows) titles.set(`quote:${row.id}`, row.title);
  }
  const orderIds = ids("order");
  if (orderIds.length > 0) {
    const rows = must(await supabase.from("orders").select("id, number_display").eq("organization_id", orgId).in("id", orderIds), "approval order titles") ?? [];
    for (const row of rows) titles.set(`order:${row.id}`, row.number_display ? `הזמנה ${row.number_display}` : "טיוטת הזמנה");
  }
  const dealIds = ids("deal");
  if (dealIds.length > 0) {
    const rows = must(await supabase.from("deals").select("id, name").eq("organization_id", orgId).in("id", dealIds), "approval deal titles") ?? [];
    for (const row of rows) titles.set(`deal:${row.id}`, row.name);
  }
  const listIds = ids("price_list");
  if (listIds.length > 0) {
    const rows = must(await supabase.from("price_lists").select("id, name").eq("organization_id", orgId).in("id", listIds), "approval price list titles") ?? [];
    for (const row of rows) titles.set(`price_list:${row.id}`, row.name);
  }
  // APR-01 credits: the record a credit request names (its original document, else the customer), under the caller's RLS
  const creditIds = (target: CreditTarget) => [
    ...new Set(all.filter((item) => item.subjectType === "credit" && item.creditTarget === target).map((item) => item.subjectId)),
  ];
  const creditDocs = creditIds("document");
  if (creditDocs.length > 0) {
    const rows = must(await supabase.from("accounting_documents").select("id, number").eq("organization_id", orgId).in("id", creditDocs), "approval credit documents") ?? [];
    for (const row of rows) titles.set(`credit:${row.id}`, `לחשבונית ${row.number}`);
  }
  const creditDeals = creditIds("deal");
  if (creditDeals.length > 0) {
    const rows = must(await supabase.from("deals").select("id, name").eq("organization_id", orgId).in("id", creditDeals), "approval credit deals") ?? [];
    for (const row of rows) titles.set(`credit:${row.id}`, row.name);
  }
  const creditContacts = creditIds("contact");
  if (creditContacts.length > 0) {
    const rows = must(await supabase.from("contacts").select("id, first_name, last_name").eq("organization_id", orgId).in("id", creditContacts), "approval credit contacts") ?? [];
    for (const row of rows) titles.set(`credit:${row.id}`, [row.first_name, row.last_name].filter(Boolean).join(" "));
  }
  const creditCompanies = creditIds("company");
  if (creditCompanies.length > 0) {
    const rows = must(await supabase.from("companies").select("id, name").eq("organization_id", orgId).in("id", creditCompanies), "approval credit companies") ?? [];
    for (const row of rows) titles.set(`credit:${row.id}`, row.name);
  }
  const titleOf = (item: { subjectType: SubjectType; subjectId: string }) => titles.get(`${item.subjectType}:${item.subjectId}`) ?? null;
  // ANS-644: the customer a customer-change request asks for, named under the caller's own RLS
  const customers = new Map<string, string>();
  const changeContacts = [...new Set(inbox.waiting.flatMap((item) => (item.customerChange?.contactId ? [item.customerChange.contactId] : [])))];
  if (changeContacts.length > 0) {
    const rows = must(await supabase.from("contacts").select("id, first_name, last_name").eq("organization_id", orgId).in("id", changeContacts), "approval change contacts") ?? [];
    for (const row of rows) customers.set(`contact:${row.id}`, [row.first_name, row.last_name].filter(Boolean).join(" "));
  }
  const changeCompanies = [...new Set(inbox.waiting.flatMap((item) => (item.customerChange?.companyId ? [item.customerChange.companyId] : [])))];
  if (changeCompanies.length > 0) {
    const rows = must(await supabase.from("companies").select("id, name").eq("organization_id", orgId).in("id", changeCompanies), "approval change companies") ?? [];
    for (const row of rows) customers.set(`company:${row.id}`, row.name);
  }
  const customerName = (change: { contactId: string | null; companyId: string | null }) =>
    [change.contactId ? customers.get(`contact:${change.contactId}`) : null, change.companyId ? customers.get(`company:${change.companyId}`) : null]
      .filter((part): part is string => Boolean(part))
      .join(" · ") || null;
  return {
    waiting: inbox.waiting.map((item) => ({
      ...item,
      title: titleOf(item),
      customerChange: item.customerChange ? { ...item.customerChange, name: customerName(item.customerChange) } : null,
    })),
    mine: inbox.mine.map((item) => ({ ...item, title: titleOf(item) })),
  };
}

/** APR (owner (572) ב, (575) ב): what an order's, a deal's or a price list's screen shows about approvals; null as getQuoteApprovalState. */
export async function getSubjectApprovalState(orgId: string, type: SubjectType, id: string): Promise<QuoteApprovalState | null> {
  if (type === "quote") return getQuoteApprovalState(orgId, id);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("approval_state", { p_org: orgId, p_type: type, p_id: id });
  if (error) return null;
  return readQuoteApprovalState(data);
}

/** APR-02 (owner (571) ב): the menu badge, how many requests wait for the caller's decision (at most 100); throws on error. */
export async function countWaitingApprovals(orgId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("approval_waiting_count", { p_org: orgId });
  if (error) throw new Error("approval_waiting_count failed");
  return typeof data === "number" ? data : 0;
}
