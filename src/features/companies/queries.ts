import "server-only";

import { withComputedValues } from "@/features/computed-fields/values-server";
import { OWNER_SORT_MAX_ROWS, withOwnerSortGuard } from "@/features/list-sort/owner-sort";
import type { Json } from "@/lib/database.types";

import { recordTypeNames } from "@/features/record-type-options/queries";
import { getUserNames } from "@/features/shell/queries";
import { PAGE_SIZE, personSearchFilter } from "@/lib/search";
import { sortColumn, type CustomSortKey, type Sort } from "@/lib/sort";
import { createClient } from "@/lib/supabase/server";
import { errorCode } from "@/lib/db-read";

export type CompanyListItem = {
  id: string;
  name: string;
  phone: string | null;
  phoneE164: string | null;
  city: string | null;
  website: string | null;
  // CON-02: the type from the list, else the older free-text type
  typeId: string | null;
  typeName: string | null;
  ownerId: string | null;
  ownerName: string | null;
  createdAt: string;
  // GAP-12: the creation date in the system it was imported from
  originalCreatedOn: string | null;
  customFields: Json;
};

// columns the company table can be sorted by (LST-02)
// owner and type are computed fields (migration 0032, record_types)
export const COMPANY_SORT_COLUMNS = {
  name: "name",
  phone: "phone",
  city: "city",
  website: "website",
  type: "sort_type",
  owner: "sort_owner",
  created: "created_at",
  // GAP-12: written by an import only
  original_created: "original_created_on",
  // PAY-03: computed field public.credit_balance(companies); offered only with the money keys (offeredSortKeys)
  credit: "credit_balance",
  // BAL-02: computed fields public.debt_balance / overdue_debt(companies); offered only with the balances keys
  debt: "debt_balance",
  overdue_debt: "overdue_debt",
  // CON-11: computed fields public.customer_status / customer_value; null (not a customer) sorts last
  customer_status: "customer_status",
  customer_value: "customer_value",
} as const;
export type CompanySortKey = keyof typeof COMPANY_SORT_COLUMNS;
export const COMPANY_DEFAULT_SORT: Sort<CompanySortKey> = { key: "name", ascending: true };

/** One page of live companies, by name unless sorted otherwise. Fetches one extra row to know if there is a next page. */
export async function listCompanies(
  orgId: string,
  options: { search: string; tagId?: string | null; page: number; sort?: Sort<CompanySortKey | CustomSortKey>; computedSort?: Record<string, string>; filter?: string | null; ids?: string[]; chunk?: { from: number; size: number } },
): Promise<{ companies: CompanyListItem[]; hasMore: boolean; sort: Sort<CompanySortKey | CustomSortKey>; ownerSortBlocked: boolean; ownerSortFellBack: boolean }> {
  const supabase = await createClient();
  // an export reads the list in larger chunks (LST-08)
  const size = options.chunk?.size ?? PAGE_SIZE;
  const from = options.chunk?.from ?? (options.page - 1) * PAGE_SIZE;

  // the list with its filters; built twice: the page, and the owner-sort probe (OPS-09)
  const filtered = () => {
    let query = supabase
      .from("companies")
      .select("id, name, phone, phone_e164, city, website, type_id, company_type, owner_id, created_at, original_created_on, custom_fields")
      .eq("organization_id", orgId)
      .is("deleted_at", null);
    const searchFilter = personSearchFilter(options.search);
    if (searchFilter) {
      query = query.or(searchFilter);
    }
    if (options.tagId) {
      query = query.contains("tag_ids", [options.tagId]);
    }
    if (options.ids) {
      query = query.in("id", options.ids);
    }
    if (options.filter) {
      query = query.or(options.filter);
    }
    return query;
  };

  // OPS-09: the owner sort only while the filtered list is small enough
  const guarded = await withOwnerSortGuard(
    options.sort ?? COMPANY_DEFAULT_SORT,
    COMPANY_DEFAULT_SORT,
    options.ids || options.chunk ? null : () => filtered().order("id").range(OWNER_SORT_MAX_ROWS, OWNER_SORT_MAX_ROWS),
    async (sort) =>
      await filtered()
        .order(sortColumn(COMPANY_SORT_COLUMNS, sort.key, options.computedSort), { ascending: sort.ascending, nullsFirst: false })
        .order("id", { ascending: sort.ascending })
        .range(from, from + size),
  );
  const { data, error } = guarded.result;
  if (error) {
    throw new Error(`companies query failed: ${errorCode(error)}`);
  }
  const rows = data.slice(0, size);
  const [owners, types] = await Promise.all([getUserNames(rows.map((row) => row.owner_id)), recordTypeNames(orgId, "company")]);

  return {
    hasMore: data.length > size,
    sort: guarded.sort,
    ownerSortBlocked: guarded.ownerSortBlocked,
    ownerSortFellBack: guarded.ownerSortFellBack,
    // FLD-12: the formula and roll-up values, under the user's RLS
    companies: await withComputedValues(orgId, "company", rows.map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      phoneE164: row.phone_e164,
      city: row.city,
      website: row.website,
      typeId: row.type_id,
      typeName: (row.type_id ? types.get(row.type_id) : null) ?? row.company_type,
      ownerId: row.owner_id,
      ownerName: row.owner_id ? (owners.get(row.owner_id) ?? null) : null,
      createdAt: row.created_at,
      originalCreatedOn: row.original_created_on,
      customFields: row.custom_fields,
    }))),
  };
}

/** A live company with its owner's name, or null. */
export async function getCompany(orgId: string, companyId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .select("id, name, country, tax_id, industry, phone, phone_e164, email, website, city, address_line, type_id, company_type, owner_id, created_at, original_created_on, custom_fields, tag_ids, parent_company_id, contact_domain_off")
    .eq("organization_id", orgId)
    .eq("id", companyId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) {
    throw new Error(`company query failed: ${errorCode(error)}`);
  }
  if (!data) {
    return null;
  }
  const [owners, types] = await Promise.all([getUserNames([data.owner_id]), recordTypeNames(orgId, "company")]);
  return {
    ...data,
    ownerName: data.owner_id ? (owners.get(data.owner_id) ?? null) : null,
    typeName: data.type_id ? (types.get(data.type_id) ?? null) : null,
  };
}

export type CompanyOption = { id: string; name: string };

/** Companies for a "pick a company" select, by name (first 500). */
export async function listCompanyOptions(orgId: string): Promise<CompanyOption[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("companies")
    .select("id, name")
    .eq("organization_id", orgId)
    .is("deleted_at", null)
    .order("name", { ascending: true })
    .limit(500);
  if (error) {
    throw new Error(`company options query failed: ${errorCode(error)}`);
  }
  return data;
}

/** How many child companies the company page lists (CON-07). */
export const CHILD_COMPANIES_SHOWN = 20;

export type CompanyLink = { id: string; name: string; city: string | null };
export type CompanyParent =
  // a live company the user reads
  | { state: "live"; id: string; name: string }
  // the parent is in the recycle bin (the link stays until it is purged)
  | { state: "trashed"; id: string; name: string }
  // set, but the user may not read it
  | { state: "hidden"; id: string };

/**
 * CON-07: the company's parent and its child companies, read with the user's rights:
 * children the user may not read are not listed and not counted.
 */
export async function getCompanyFamily(
  orgId: string,
  companyId: string,
  parentId: string | null,
): Promise<{ parent: CompanyParent | null; children: CompanyLink[]; childCount: number }> {
  const supabase = await createClient();
  const [parentResult, childResult] = await Promise.all([
    parentId
      ? supabase.from("companies").select("id, name, deleted_at").eq("organization_id", orgId).eq("id", parentId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("companies")
      .select("id, name, city", { count: "exact" })
      .eq("organization_id", orgId)
      .eq("parent_company_id", companyId)
      .is("deleted_at", null)
      .order("name", { ascending: true })
      .order("id", { ascending: true })
      .limit(CHILD_COMPANIES_SHOWN),
  ]);
  if (parentResult.error) {
    throw new Error(`parent company query failed: ${errorCode(parentResult.error)}`);
  }
  if (childResult.error) {
    throw new Error(`child companies query failed: ${errorCode(childResult.error)}`);
  }
  const row = parentResult.data;
  const parent: CompanyParent | null = !parentId
    ? null
    : !row
      ? { state: "hidden", id: parentId }
      : { state: row.deleted_at ? "trashed" : "live", id: row.id, name: row.name };
  return { parent, children: childResult.data, childCount: childResult.count ?? childResult.data.length };
}
