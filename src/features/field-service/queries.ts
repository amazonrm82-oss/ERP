import "server-only";

import { must } from "@/lib/db-read";
import { ilikeAny } from "@/lib/search";
import { createClient } from "@/lib/supabase/server";
import type { AssetRow } from "@/lib/database.types";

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

