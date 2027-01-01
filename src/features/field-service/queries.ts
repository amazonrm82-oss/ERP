import "server-only";

import { must } from "@/lib/db-read";
import { ilikeAny } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import { listMembers } from "@/features/settings/queries";
import type { AssetRow, ServiceCallRow, ServiceCallTypeRow } from "@/lib/database.types";

import { isServiceCallStatus, OPEN_SERVICE_CALL_STATUSES, type ServiceCallStatus } from "./model";
import type { FieldServiceSubject } from "./paths";

// FSM-01: every read runs with the user's session, so RLS decides which assets are seen (the asset's contact, else its
// company, else its deal, read under their own rules).

export const ASSET_LIST_LIMIT = 200;

const LIST_COLUMNS = "id, name, product_id, serial_number, installed_on, address, warranty_ends_on, contact_id, company_id, deal_id, created_at";

export type AssetListItem = Pick<
  AssetRow,
  "id" | "name" | "product_id" | "serial_number" | "installed_on" | "address" | "warranty_ends_on" | "contact_id" | "company_id" | "deal_id" | "created_at"
> & { productName: string | null; customerName: string | null };

type Names = { contacts: Map<string, string>; companies: Map<string, string>; deals: Map<string, string>; products: Map<string, string> };

/** Display names of the records a list of rows links, each read with the user's session (what RLS hides stays unnamed). */
export async function linkedNames(
  orgId: string,
  rows: Array<{ contact_id?: string | null; company_id?: string | null; deal_id?: string | null; product_id?: string | null }>,
): Promise<Names> {
  const supabase = await createClient();
  const ids = (key: "contact_id" | "company_id" | "deal_id" | "product_id") => [...new Set(rows.map((r) => r[key]).filter((v): v is string => !!v))];
  const read = async (table: "contacts" | "companies" | "deals" | "products", column: string, list: string[]) => {
    if (list.length === 0) return new Map<string, string>();
    const data = must(await supabase.from(table).select(`id, ${column}`).eq("organization_id", orgId).in("id", list), table) as unknown as Array<
      Record<string, string | null>
    >;
    return new Map(data.map((r) => [r.id as string, (r[column] ?? "").trim()]));
  };
  const [contacts, companies, deals, products] = await Promise.all([
    read("contacts", "full_name", ids("contact_id")),
    read("companies", "name", ids("company_id")),
    read("deals", "name", ids("deal_id")),
    read("products", "name", ids("product_id")),
  ]);
  return { contacts, companies, deals, products };
}

function customerName(row: { contact_id: string | null; company_id: string | null }, names: Names): string | null {
  return (row.contact_id && names.contacts.get(row.contact_id)) || (row.company_id && names.companies.get(row.company_id)) || null;
}

/** The assets the user reads, newest first (at most ASSET_LIST_LIMIT), optionally of one record or matching a search. */
export async function listAssets(
  orgId: string,
  options: { subject?: FieldServiceSubject; query?: string } = {},
): Promise<{ items: AssetListItem[]; more: boolean }> {
  const supabase = await createClient();
  let request = supabase
    .from("assets")
    .select(LIST_COLUMNS)
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .order("id")
    .limit(ASSET_LIST_LIMIT + 1);
  if (options.subject) request = request.eq(`${options.subject.kind}_id`, options.subject.id);
  const search = options.query ? ilikeAny(["name", "serial_number"], options.query) : null;
  if (search) request = request.or(search);
  const rows = must(await request, "assets") as AssetListItem[];
  const page = rows.slice(0, ASSET_LIST_LIMIT);
  const names = await linkedNames(orgId, page);
  return {
    items: page.map((r) => ({ ...r, productName: r.product_id ? (names.products.get(r.product_id) ?? null) : null, customerName: customerName(r, names) })),
    more: rows.length > ASSET_LIST_LIMIT,
  };
}

export type AssetDetail = AssetRow & { names: Names };

/** One asset the user reads, or null. */
export async function getAsset(orgId: string, assetId: string): Promise<AssetDetail | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("assets").select("*").eq("organization_id", orgId).eq("id", assetId).maybeSingle(), "asset") as AssetRow | null;
  if (!row) return null;
  return { ...row, names: await linkedNames(orgId, [row]) };
}

/** The name of one record a new asset is opened from (read with the user's session), for the form's pickers. */
export async function subjectChoice(orgId: string, subject: FieldServiceSubject): Promise<{ id: string; label: string } | null> {
  const names = await linkedNames(orgId, [{ [`${subject.kind}_id`]: subject.id }]);
  const map = subject.kind === "contact" ? names.contacts : subject.kind === "company" ? names.companies : names.deals;
  const label = map.get(subject.id);
  return label === undefined ? null : { id: subject.id, label: label || "ללא שם" };
}

// ----------------------------------------------------------------------------
// FSM-02: service calls (RLS: the customer record's rule, or the call's technician)
// ----------------------------------------------------------------------------

export const SERVICE_CALL_LIST_LIMIT = 200;

const CALL_COLUMNS =
  "id, type_id, asset_id, technician_id, window_start, window_end, status, description, contact_id, company_id, deal_id, ticket_id, source, completed_at, created_at";

type CallRaw = Pick<
  ServiceCallRow,
  "id" | "type_id" | "asset_id" | "technician_id" | "window_start" | "window_end" | "status" | "description" | "contact_id" | "company_id" | "deal_id" | "ticket_id" | "source" | "completed_at" | "created_at"
>;

/** The database stores the closed lists as checked text; the app reads them as its unions (an unknown value falls back). */
export type ServiceCallListItem = Omit<CallRaw, "status" | "source"> & {
  status: ServiceCallStatus;
  source: "manual" | "ticket" | "deal";
} & { typeName: string | null; assetName: string | null; technicianName: string | null; customerName: string | null };

export type ServiceCallScope = "open" | "mine" | "done" | "all";
export const SERVICE_CALL_SCOPES: readonly ServiceCallScope[] = ["open", "mine", "done", "all"];
export const SERVICE_CALL_SCOPE_LABELS: Record<ServiceCallScope, string> = { open: "פתוחות", mine: "שלי כטכנאי", done: "הושלמו ובוטלו", all: "הכל" };

export type ServiceCallTypeItem = Pick<ServiceCallTypeRow, "id" | "name" | "position" | "is_active">;

/** The business's service call types, in their order (members read the list). */
export async function listServiceCallTypes(orgId: string): Promise<ServiceCallTypeItem[]> {
  const supabase = await createClient();
  return must(
    await supabase.from("service_call_types").select("id, name, position, is_active").eq("organization_id", orgId).order("position").order("name").order("id"),
    "service call types",
  ) as ServiceCallTypeItem[];
}

async function decorate(orgId: string, rows: CallRaw[]): Promise<ServiceCallListItem[]> {
  const supabase = await createClient();
  const [names, types, members] = await Promise.all([linkedNames(orgId, rows), listServiceCallTypes(orgId), listMembers(orgId)]);
  const assetIds = [...new Set(rows.map((r) => r.asset_id).filter((v): v is string => !!v))];
  const assets =
    assetIds.length === 0
      ? new Map<string, string>()
      : new Map((must(await supabase.from("assets").select("id, name").eq("organization_id", orgId).in("id", assetIds), "assets") as Array<{ id: string; name: string }>).map((a) => [a.id, a.name]));
  const typeName = new Map(types.map((t) => [t.id, t.name]));
  const memberName = new Map(members.map((m) => [m.userId, m.name]));
  return rows.map((r) => ({
    ...r,
    status: isServiceCallStatus(r.status) ? r.status : "open",
    source: r.source === "ticket" || r.source === "deal" ? r.source : "manual",
    typeName: r.type_id ? (typeName.get(r.type_id) ?? null) : null,
    assetName: r.asset_id ? (assets.get(r.asset_id) ?? null) : null,
    technicianName: r.technician_id ? (memberName.get(r.technician_id) ?? null) : null,
    customerName: customerName(r, names),
  }));
}

/** The service calls the user reads, by arrival window (the newest first when none), at most SERVICE_CALL_LIST_LIMIT. */
export async function listServiceCalls(
  orgId: string,
  options: { scope?: ServiceCallScope; userId?: string; subject?: FieldServiceSubject | { kind: "ticket" | "asset"; id: string } } = {},
): Promise<{ items: ServiceCallListItem[]; more: boolean }> {
  const supabase = await createClient();
  let request = supabase
    .from("service_calls")
    .select(CALL_COLUMNS)
    .eq("organization_id", orgId)
    .order("window_start", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false })
    .order("id")
    .limit(SERVICE_CALL_LIST_LIMIT + 1);
  const scope = options.scope ?? "all";
  if (scope === "open") request = request.in("status", [...OPEN_SERVICE_CALL_STATUSES]);
  if (scope === "done") request = request.in("status", ["done", "cancelled"]);
  if (scope === "mine" && options.userId) request = request.eq("technician_id", options.userId).in("status", [...OPEN_SERVICE_CALL_STATUSES]);
  if (options.subject) request = request.eq(`${options.subject.kind}_id`, options.subject.id);
  const rows = must(await request, "service calls") as CallRaw[];
  const page = rows.slice(0, SERVICE_CALL_LIST_LIMIT);
  return { items: await decorate(orgId, page), more: rows.length > SERVICE_CALL_LIST_LIMIT };
}

/** One service call the user reads, or null. */
export async function getServiceCall(orgId: string, callId: string): Promise<ServiceCallListItem | null> {
  const supabase = await createClient();
  const row = must(await supabase.from("service_calls").select(CALL_COLUMNS).eq("organization_id", orgId).eq("id", callId).maybeSingle(), "service call") as CallRaw | null;
  if (!row) return null;
  return (await decorate(orgId, [row]))[0];
}

/** Active non-viewer members, the technicians a call may name. */
export async function listTechnicians(orgId: string): Promise<Array<{ id: string; name: string }>> {
  const members = await listMembers(orgId);
  return members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ id: m.userId, name: m.name }));
}
