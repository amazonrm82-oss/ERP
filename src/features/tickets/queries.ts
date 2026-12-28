import "server-only";

import { listMembers, listTeams } from "@/features/settings/queries";
import { must } from "@/lib/db-read";
import { textSearchFilter } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import type { TicketRow } from "@/lib/database.types";

import {
  isTicketPriority,
  isTicketStatus,
  OPEN_TICKET_STATUSES,
  TICKET_CHANNELS,
  TICKET_PRIORITIES,
  type TicketChannel,
  type TicketPriority,
  type TicketStatus,
} from "./model";

/** The database stores the closed lists as checked text; the app reads them as its unions (an unknown value falls back). */
type Narrowed<T> = Omit<T, "status" | "priority" | "channel"> & { status: TicketStatus; priority: TicketPriority; channel: TicketChannel };
function narrow<T extends { status: string; priority: string; channel: string }>(row: T): Narrowed<T> {
  return {
    ...row,
    status: isTicketStatus(row.status) ? row.status : "open",
    priority: isTicketPriority(row.priority) ? row.priority : "normal",
    channel: (TICKET_CHANNELS as readonly string[]).includes(row.channel) ? (row.channel as TicketChannel) : "other",
  };
}

// TKT-01 .. TKT-04: every read runs with the user's session, so RLS decides which tickets are seen (the records' rule on
// owner and team, plus the ticket's creator).

export type TicketScope = "open" | "mine" | "closed" | "all" | "trash";
export const TICKET_SCOPES: readonly TicketScope[] = ["open", "mine", "closed", "all", "trash"];
export const TICKET_SCOPE_LABELS: Record<TicketScope, string> = { open: "פתוחות", mine: "שלי", closed: "סגורות ונפתרו", all: "הכל", trash: "סל המחזור" };

export type TicketListItem = Narrowed<Pick<
  TicketRow,
  "id" | "number" | "subject" | "status" | "priority" | "channel" | "owner_id" | "category_id" | "contact_id" | "company_id" | "created_at" | "first_response_at" | "resolved_at" | "response_due_at" | "resolve_due_at" | "waiting_since" | "deleted_at"
>> & { ownerName: string | null; categoryName: string | null; customerName: string | null };

const LIST_COLUMNS =
  "id, number, subject, status, priority, channel, owner_id, category_id, contact_id, company_id, created_at, first_response_at, resolved_at, response_due_at, resolve_due_at, waiting_since, deleted_at";

export const TICKET_LIST_LIMIT = 200;

async function names(table: "contacts" | "companies", ids: string[], orgId: string): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const supabase = await createClient();
  const column = table === "contacts" ? "full_name" : "name";
  const rows = must(await supabase.from(table).select(`id, ${column}`).eq("organization_id", orgId).in("id", ids), table) as unknown as Array<
    Record<string, string | null>
  >;
  return new Map(rows.map((r) => [r.id as string, (r[column] ?? "").trim() || (table === "contacts" ? "איש קשר" : "חברה")]));
}

/** The tickets of one scope, newest first (at most TICKET_LIST_LIMIT), with their names joined in code. */
export async function listTickets(orgId: string, userId: string, scope: TicketScope, query: string): Promise<{ items: TicketListItem[]; more: boolean }> {
  const supabase = await createClient();
  let request = supabase.from("tickets").select(LIST_COLUMNS).eq("organization_id", orgId);
  // owner (942) ב: binned tickets show only in the recycle bin scope
  request = scope === "trash" ? request.not("deleted_at", "is", null) : request.is("deleted_at", null);
  if (scope === "open") request = request.in("status", [...OPEN_TICKET_STATUSES]);
  if (scope === "mine") request = request.eq("owner_id", userId).in("status", [...OPEN_TICKET_STATUSES]);
  if (scope === "closed") request = request.in("status", ["resolved", "closed"]);
  // RVW-251: the folded subject (public.search_text(tickets)), as every list searches (FXC-11)
  const filter = textSearchFilter(query);
  if (filter) request = request.or(filter);
  const ordered = scope === "trash" ? request.order("deleted_at", { ascending: false }) : request.order("created_at", { ascending: false });
  const rows = must(await ordered.order("number", { ascending: false }).order("id").limit(TICKET_LIST_LIMIT + 1), "tickets");
  const more = rows.length > TICKET_LIST_LIMIT;
  const shown = rows.slice(0, TICKET_LIST_LIMIT);
  const [members, categories, contacts, companies] = await Promise.all([
    listMembers(orgId),
    listTicketCategories(orgId),
    names("contacts", [...new Set(shown.map((r) => r.contact_id).filter((v): v is string => v !== null))], orgId),
    names("companies", [...new Set(shown.map((r) => r.company_id).filter((v): v is string => v !== null))], orgId),
  ]);
  const memberName = new Map(members.map((m) => [m.userId, m.name]));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  return {
    more,
    items: shown.map((r) => ({
      ...narrow(r),
      ownerName: r.owner_id ? (memberName.get(r.owner_id) ?? null) : null,
      categoryName: r.category_id ? (categoryName.get(r.category_id) ?? null) : null,
      customerName: (r.contact_id ? contacts.get(r.contact_id) : null) ?? (r.company_id ? companies.get(r.company_id) : null) ?? null,
    })),
  };
}

export type TicketDetails = Narrowed<TicketRow> & {
  contactName: string | null;
  contactPhone: string | null;
  companyName: string | null;
  // TKT-02: the lead a web form or a shared inbox opened the ticket for (null when not read)
  leadName: string | null;
};

/** One ticket the user reads, or null (not found or not permitted). */
export async function getTicket(orgId: string, ticketId: string): Promise<TicketDetails | null> {
  const supabase = await createClient();
  const ticket = must(await supabase.from("tickets").select("*").eq("organization_id", orgId).eq("id", ticketId).maybeSingle(), "ticket");
  if (!ticket) return null;
  const [contact, company, lead] = await Promise.all([
    ticket.contact_id
      ? supabase.from("contacts").select("full_name, phone_e164").eq("organization_id", orgId).eq("id", ticket.contact_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    ticket.company_id
      ? supabase.from("companies").select("name").eq("organization_id", orgId).eq("id", ticket.company_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    ticket.lead_id
      ? supabase.from("leads").select("full_name").eq("organization_id", orgId).eq("id", ticket.lead_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  const l = must(lead, "lead") as { full_name: string | null } | null;
  const c = must(contact, "contact") as { full_name: string | null; phone_e164: string | null } | null;
  const co = must(company, "company") as { name: string | null } | null;
  return {
    ...narrow(ticket),
    contactName: ticket.contact_id ? c?.full_name?.trim() || "איש קשר" : null,
    contactPhone: c?.phone_e164 ?? null,
    companyName: ticket.company_id ? co?.name?.trim() || "חברה" : null,
    leadName: ticket.lead_id && l ? l.full_name?.trim() || "ליד" : null,
  };
}

export type TicketReply = { id: string; channel: TicketChannel; body: string | null; createdBy: string | null; createdAt: string };

/** Owner (938) ב: the replies logged on a ticket, newest first (RLS: whoever reads the ticket). */
export async function listTicketReplies(orgId: string, ticketId: string): Promise<TicketReply[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("ticket_replies")
      .select("id, channel, body, created_by, created_at")
      .eq("organization_id", orgId)
      .eq("ticket_id", ticketId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(200),
    "ticket_replies",
  );
  return rows.map((r) => ({
    id: r.id,
    channel: (TICKET_CHANNELS as readonly string[]).includes(r.channel) ? (r.channel as TicketChannel) : "other",
    body: r.body,
    createdBy: r.created_by,
    createdAt: r.created_at,
  }));
}

export type TicketCategory = { id: string; name: string; isActive: boolean };

export async function listTicketCategories(orgId: string): Promise<TicketCategory[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("ticket_categories").select("id, name, is_active").eq("organization_id", orgId).order("position").order("name"),
    "ticket_categories",
  );
  return rows.map((r) => ({ id: r.id, name: r.name, isActive: r.is_active }));
}

export type CannedReply = { id: string; name: string; body: string; isActive: boolean };

export async function listCannedReplies(orgId: string): Promise<CannedReply[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("ticket_canned_replies").select("id, name, body, is_active").eq("organization_id", orgId).order("position").order("name"),
    "ticket_canned_replies",
  );
  return rows.map((r) => ({ id: r.id, name: r.name, body: r.body, isActive: r.is_active }));
}

export type TicketTarget = { priority: TicketPriority; responseMinutes: number | null; resolveMinutes: number | null; exists: boolean };

/** The four priorities' targets (a missing row shows as no target; the seed makes all four). */
export async function listTicketTargets(orgId: string): Promise<TicketTarget[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("ticket_targets").select("priority, response_minutes, resolve_minutes").eq("organization_id", orgId),
    "ticket_targets",
  );
  const byPriority = new Map(rows.map((r) => [r.priority, r]));
  return [...TICKET_PRIORITIES].reverse().map((priority) => {
    const row = byPriority.get(priority);
    return { priority, responseMinutes: row?.response_minutes ?? null, resolveMinutes: row?.resolve_minutes ?? null, exists: Boolean(row) };
  });
}

export type TicketPeople = { members: Array<{ id: string; name: string }>; teams: Array<{ id: string; name: string }> };

/** Who may own a ticket (active members who are not viewers) and the teams, for the form's pickers. */
export async function getTicketPeople(orgId: string): Promise<TicketPeople> {
  const [members, teams] = await Promise.all([listMembers(orgId), listTeams(orgId)]);
  return {
    members: members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name })),
    teams: teams.map((t) => ({ id: t.id, name: t.name })),
  };
}
