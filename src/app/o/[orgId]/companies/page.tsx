import type { Metadata } from "next";
import Form from "next/form";

import { ListTools } from "@/components/list-tools";
import { RecordCards } from "@/components/record-cards";
import { Pagination } from "@/components/ui/pagination";
import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { PlusIcon, SearchIcon, BuildingIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { CompaniesTable } from "@/features/companies/components/companies-table";
import { getCreditNumbers } from "@/features/allocations/queries";
import { getDebtNumbers } from "@/features/balances/queries";
import { COMPANY_DEFAULT_SORT, COMPANY_SORT_COLUMNS, listCompanies } from "@/features/companies/queries";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { inlineEditing } from "@/features/inline-edit/server";
import { getCustomerNumbers } from "@/features/customer-status/queries";
import { OwnerSortNote } from "@/features/list-sort/components/owner-sort-note";
import { CUSTOM_PREFIX, CUSTOMER_COLUMNS, DEBT_COLUMNS, offeredSortKeys, resolveColumns } from "@/features/list-columns/columns";
import { ColumnsPanel } from "@/features/list-columns/components/columns-panel";
import { getListColumns } from "@/features/list-columns/queries";
import { withFieldRefs } from "@/features/custom-fields/refs";
import { computedSortColumns } from "@/features/computed-fields/config";
import { sortableField } from "@/features/custom-fields/types";
import { ExportMenu, exportHref } from "@/features/list-export/components/export-menu";
import { aiFilterOffered } from "@/features/list-filters/ai-filter-offered";
import { AdvancedFilter } from "@/features/list-filters/components/advanced-filter";
import { prepareListFilter, startListFilterLookups } from "@/features/list-filters/prepare";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { getOrgContext } from "@/features/shell/queries";
import { listTags } from "@/features/tags/queries";
import { SavedViewsBar } from "@/features/views/components/saved-views-bar";
import { viewChips } from "@/features/views/server";
import { isUuid, paths } from "@/lib/paths";
import { firstParam, parsePage } from "@/lib/search";
import { nextSort, parseSort, sortValue, type CustomSortKey, type Sort } from "@/lib/sort";

export const metadata: Metadata = { title: "חברות" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function CompaniesPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const context = await getOrgContext(orgId);
  // PRM-01: extra permissions (export)
  const granted = await getMyPermissions(orgId);
  const { canWrite } = context;

  const search = firstParam(query.q).trim();
  const tagParam = firstParam(query.tag);
  const tagId = isUuid(tagParam) ? tagParam : null;
  const page = parsePage(query.page);
  // FXC-09: the columns and the filter's choices load side by side; prepareListFilter reuses the same reads
  const [listColumns] = await Promise.all([getListColumns(orgId, "company"), startListFilterLookups(orgId, "company")]);
  // the advanced filter (LST-05), checked against the list's fields
  const filter = await prepareListFilter(orgId, "company", firstParam(query.f), context.user.id, listColumns.fields);
  const filterParam = filter.tree ? JSON.stringify(filter.tree) : null;
  // any column the list can show sorts, custom fields included (LST-02, LST-03)
  const sortKeys = [...offeredSortKeys(Object.keys(COMPANY_SORT_COLUMNS), listColumns.catalog, listColumns.unsortable), ...listColumns.fields.filter(sortableField).map((f) => `${CUSTOM_PREFIX}${f.key}`)] as Array<
    keyof typeof COMPANY_SORT_COLUMNS | CustomSortKey
  >;
  const requestedSort = parseSort(firstParam(query.sort), sortKeys, COMPANY_DEFAULT_SORT as Sort<(typeof sortKeys)[number]>);
  const [editing, tags, viewData, { companies, hasMore, sort, ownerSortBlocked, ownerSortFellBack }] = await Promise.all([
    inlineEditing(orgId, context),
    listTags(orgId),
    viewChips(orgId, "company", context),
    listCompanies(orgId, { search, tagId, page, sort: requestedSort, computedSort: computedSortColumns(listColumns.fields), filter: filter.logic }),
  ]);

  const views = viewData.chips;
  // a saved view in use (LST-04): its columns replace the user's own while it is open
  const activeView = views.find((view) => view.id === firstParam(query.sv)) ?? null;
  const shownColumns = activeView?.config.columns ? resolveColumns("company", activeView.config.columns, listColumns.catalog) : listColumns.columns;
  // PAY-03: the credit only when the column is shown (it is in the catalog only for people who see money)
  const credit = shownColumns.some((c) => c.key === "credit") ? await getCreditNumbers(orgId, "companies", companies.map((c) => c.id)) : undefined;
  // BAL-02: the debt only when a debt column is shown (in the catalog only for people who see balances)
  const debt = shownColumns.some((c) => DEBT_COLUMNS.includes(c.key)) ? await getDebtNumbers(orgId, "companies", companies.map((c) => c.id)) : undefined;
  // CON-11: the customer status and value only when one of the two columns is shown
  const customer = shownColumns.some((c) => CUSTOMER_COLUMNS.includes(c.key)) ? await getCustomerNumbers(orgId, "companies", companies.map((c) => c.id)) : undefined;

  const listHref = (target: number, sortParam: string) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (tagId) next.set("tag", tagId);
    if (sortParam !== sortValue(COMPANY_DEFAULT_SORT)) next.set("sort", sortParam);
    if (filterParam) next.set("f", filterParam);
    if (activeView) next.set("sv", activeView.id);
    if (target > 1) next.set("page", String(target));
    const suffix = next.toString();
    return suffix ? `${paths.companies(orgId)}?${suffix}` : paths.companies(orgId);
  };
  const hrefFor = (target: number) => listHref(target, sortValue(sort));
  // a new sort starts again from the first page; dates start with the newest
  const sortHref = (key: string) => listHref(1, sortValue(nextSort(sort, key as (typeof sortKeys)[number], key !== "created")));

  const newCompanyButton = canWrite ? (
    <ButtonLink href={paths.companyNew(orgId)}>
      <PlusIcon className="size-4.5" />
      חברה חדשה
    </ButtonLink>
  ) : null;

  return (
    <>
      <PageHeader title="חברות" description="הארגונים שהעסק עובד איתם, ואנשי הקשר והעסקאות של כל אחד." actions={
          <>
            {newCompanyButton}
            <ScreenHelp orgId={orgId} screen="companies" />
          </>
        }
      />

      <OwnerSortNote show={ownerSortFellBack} />
      {/* issue #30: one toolbar row on a computer (search and filter, then the advanced filter, columns and export), the
          top of the table's card; the saved views in the same card under it */}
      <ListTools
        active={(filter.tree ? 1 : 0) + (tagId ? 1 : 0)}
        search={
          <Form action={paths.companies(orgId)} role="search" className="flex flex-wrap items-end gap-2">
            <TextField
              label="חיפוש חברות"
              hideLabel
              name="q"
              type="search"
              placeholder="חיפוש לפי שם, ח.פ., עיר או טלפון"
              defaultValue={search}
              className="min-w-0 flex-[1_1_14rem] sm:max-w-md"
            />
            {tags.length > 0 ? (
              <SelectField label="תגית" hideLabel name="tag" defaultValue={tagId ?? ""} className="flex-[1_1_9rem] sm:max-w-52">
                <option value="">כל התגיות</option>
                {tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>
                    {tag.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <button type="submit" className={buttonClasses("secondary")}>
              <SearchIcon className="size-4.5" />
              חיפוש
            </button>
          </Form>
        }
      >
        <div className="md:order-last md:basis-full [&>div]:mb-0">
          <SavedViewsBar
            orgId={orgId}
            objectType="company"
            listPath={paths.companies(orgId)}
            views={views}
            activeViewId={activeView?.id ?? null}
            current={{ q: search || undefined, f: filterParam ?? undefined, tag: tagId ?? undefined }}
            currentSort={sortValue(sort)}
            currentColumns={shownColumns}
            teams={viewData.teams}
            canSave={context.role !== "viewer"}
            canShare={context.role === "owner" || context.role === "admin"}
          />
        </div>
        <div className="flex flex-wrap items-start gap-2 md:ms-auto md:justify-end">
          <AdvancedFilter
            fields={filter.fields}
            current={filter.tree}
            skipped={filter.skipped}
            ai={(await aiFilterOffered(orgId)) ? { orgId, object: "company" } : undefined}
            listPath={paths.companies(orgId)}
            keep={Object.fromEntries(Object.entries({ q: search, tag: tagId ?? "" }).filter(([, v]) => v))}
          />
          {activeView?.config.columns ? (
            <p className="py-2 text-sm text-ink-soft">העמודות לפי התצוגה &quot;{activeView.name}&quot;</p>
          ) : (
            <ColumnsPanel orgId={orgId} object="company" catalog={listColumns.catalog} columns={listColumns.columns} saved={listColumns.saved} />
          )}
          {canExport(context.role, granted) ? <ExportMenu href={exportHref(paths.companies(orgId), listHref(1, sortValue(sort)))} /> : null}
        </div>
      </ListTools>

      {companies.length > 0 ? (
        <>
          <RecordCards
            label="חברות"
            className="md:hidden"
            cards={companies.map((company) => ({
              id: company.id,
              href: paths.company(orgId, company.id),
              title: company.name,
              details: [company.typeName, company.city, company.ownerName ? `אחראי: ${company.ownerName}` : null],
              phone: company.phone,
              phoneE164: company.phoneE164,
            }))}
          />
          <div data-list-body="" className="hidden md:block">
            <CompaniesTable
              orgId={orgId}
              companies={companies}
              columns={shownColumns}
              catalog={listColumns.catalog}
              fields={await withFieldRefs(orgId, listColumns.fields, companies.map((row) => row.customFields))}
              sort={sort}
              sortHref={sortHref}
              ownerSortBlocked={ownerSortBlocked}
              editing={editing}
              tags={tags}
              credit={credit}
              debt={debt}
              moneyUnsortable={listColumns.unsortable}
              customer={customer}
            />
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-line bg-surface">
          {search !== "" || tagId !== null || filter.tree !== null || page > 1 ? (
            <EmptyState kind="search"
              title="לא נמצאו חברות"
              description="אין חברות שמתאימות לחיפוש או לסינון. נסו מילה אחרת או נקו את הסינון."
              action={
                <ButtonLink href={paths.companies(orgId)} variant="secondary">
                  ניקוי הסינון
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState icon={<BuildingIcon />} title="עוד אין חברות" description="חברה נוצרת כשממירים ליד עם שם חברה, או ידנית מכאן." action={newCompanyButton} />
          )}
        </div>
      )}

      <Pagination page={page} hasMore={hasMore} hrefFor={hrefFor} />
    </>
  );
}
