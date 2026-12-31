import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";

import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { PlusIcon, SearchIcon, TagIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { CUSTOM_PREFIX, resolveColumns } from "@/features/list-columns/columns";
import { sortableField } from "@/features/custom-fields/types";
import { readProductImages } from "@/features/products/image-server";
import { ListTools } from "@/components/list-tools";
import { ColumnsPanel } from "@/features/list-columns/components/columns-panel";
import { getListColumns } from "@/features/list-columns/queries";
import { ExportMenu, exportHref } from "@/features/list-export/components/export-menu";
import { AdvancedFilter } from "@/features/list-filters/components/advanced-filter";
import { prepareListFilter, startListFilterLookups } from "@/features/list-filters/prepare";
import { libraryPath } from "@/features/library/paths";
import { priceListsPath } from "@/features/price-lists/paths";
import { ProductsTable, ProductStatusBadge } from "@/features/products/components/products-table";
import { billingSuffix, productPriceText } from "@/features/products/display";
import { listProductCategories, listProductUnits } from "@/features/products/list-queries";
import { categoryLabel, categoryOptions, categoryWithChildren } from "@/features/products/lists";
import { productNewPath, productPath, productsPath } from "@/features/products/paths";
import {
  listProducts,
  PRODUCT_DEFAULT_SORT,
  PRODUCT_SORT_COLUMNS,
  PRODUCT_STATUS_FILTERS,
  type ProductListSortKey,
  type ProductSortKey,
  type ProductStatusFilter,
} from "@/features/products/queries";
import { PRODUCT_KIND_LABELS, PRODUCT_KINDS, type ProductKind } from "@/features/products/schema";
import { canEditCatalog, canImportWith } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { SavedViewsBar } from "@/features/views/components/saved-views-bar";
import { viewChips } from "@/features/views/server";
import { isUuid, paths } from "@/lib/paths";
import { firstParam, parsePage } from "@/lib/search";
import { nextSort, parseSort, sortValue, type Sort } from "@/lib/sort";

export const metadata: Metadata = { title: "מוצרים" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const STATUS_LABELS: Record<Exclude<ProductStatusFilter, "">, string> = { active: "פעילים", inactive: "לא פעילים", archived: "בארכיון" };

/**
 * PRD-01: the organization's catalog of products and services. Everyone reads it; owners and admins edit.
 * LST-09: the shared list pieces too: advanced filter, the user's columns, saved views, editing in the
 * cell, bulk actions and export (all of it, or the picked rows).
 */
export default async function ProductsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const context = await getOrgContext(orgId);
  // PRM-01: extra permissions (export)
  const granted = await getMyPermissions(orgId);
  const canEdit = canEditCatalog(context.role, granted) && context.canWrite;
  // a products import needs both the catalog and the import rules (PRM-01)
  const canImportProducts = canEdit && canImportWith(context.role, granted);

  const search = firstParam(query.q).trim();
  const categoryParam = firstParam(query.category);
  const kindParam = firstParam(query.kind);
  const statusParam = firstParam(query.status);
  const kind = (PRODUCT_KINDS as readonly string[]).includes(kindParam) ? (kindParam as ProductKind) : null;
  const status: ProductStatusFilter = (PRODUCT_STATUS_FILTERS as readonly string[]).includes(statusParam) ? (statusParam as ProductStatusFilter) : "";
  const page = parsePage(query.page);

  // FXC-09: the columns and the filter's choices load side by side; prepareListFilter reuses the same reads
  // PL-05: the bulk price update, for catalog editors with the plan key
  const bulkPricesPromise = canEdit ? orgHasFeature(orgId, "bulk_price_update") : Promise.resolve(false);
  const [categories, units, hasPriceLists, listColumns] = await Promise.all([
    listProductCategories(orgId),
    listProductUnits(orgId),
    orgHasFeature(orgId, "price_lists"),
    getListColumns(orgId, "product"),
    startListFilterLookups(orgId, "product"),
  ]);
  // PRD-01 follow-up: the product fields filter and sort like the other lists' custom fields
  const filter = await prepareListFilter(orgId, "product", firstParam(query.f), context.user.id, listColumns.fields);
  const sortKeys = [
    ...(Object.keys(PRODUCT_SORT_COLUMNS) as ProductSortKey[]),
    ...listColumns.fields.filter(sortableField).map((field) => `${CUSTOM_PREFIX}${field.key}` as const),
  ] as ProductListSortKey[];
  const sort = parseSort(firstParam(query.sort), sortKeys, PRODUCT_DEFAULT_SORT as Sort<ProductListSortKey>);
  const filterParam = filter.tree ? JSON.stringify(filter.tree) : null;
  const categoryId = isUuid(categoryParam) && categories.some((c) => c.id === categoryParam) ? categoryParam : null;
  const [{ products, hasMore }, viewData] = await Promise.all([
    listProducts(orgId, {
      search,
      categoryIds: categoryId ? categoryWithChildren(categories, categoryId) : null,
      kind,
      status,
      page,
      sort,
      filter: filter.logic,
    }),
    viewChips(orgId, "product", context),
  ]);
  const views = viewData.chips;
  const [showBulkPrices, images] = await Promise.all([
    bulkPricesPromise,
    // PRD-01 follow-up: the image of each product on screen
    readProductImages(
      orgId,
      products.map((product) => product.id),
    ),
  ]);
  const activeView = views.find((view) => view.id === firstParam(query.sv)) ?? null;
  const shownColumns = activeView?.config.columns ? resolveColumns("product", activeView.config.columns, listColumns.catalog) : listColumns.columns;
  const exportAllowed = canExport(context.role, granted);

  const categoryLabels = new Map(categories.map((c) => [c.id, categoryLabel(categories, c.id) ?? c.name]));
  const unitNames = new Map(units.map((u) => [u.id, u.name]));

  const listHref = (target: number, sortParam: string) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (categoryId) next.set("category", categoryId);
    if (kind) next.set("kind", kind);
    if (status) next.set("status", status);
    if (sortParam !== sortValue(PRODUCT_DEFAULT_SORT)) next.set("sort", sortParam);
    if (filterParam) next.set("f", filterParam);
    if (activeView) next.set("sv", activeView.id);
    if (target > 1) next.set("page", String(target));
    const suffix = next.toString();
    return suffix ? `${productsPath(orgId)}?${suffix}` : productsPath(orgId);
  };
  const hrefFor = (target: number) => listHref(target, sortValue(sort));
  // a new sort starts again from the first page; dates and prices start with the highest
  const sortHref = (key: string) => listHref(1, sortValue(nextSort(sort, key as ProductListSortKey, key !== "created" && key !== "price")));
  const filtered = search !== "" || categoryId !== null || kind !== null || status !== "" || filter.tree !== null || page > 1;
  // what the advanced filter and a saved view keep from the page's own search and selects
  const kept: Record<string, string> = Object.fromEntries(
    Object.entries({ q: search, category: categoryId ?? "", kind: kind ?? "", status }).filter(([, value]) => value !== ""),
  );

  const newButton = canEdit ? (
    <ButtonLink href={productNewPath(orgId)}>
      <PlusIcon className="size-4.5" />
      מוצר חדש
    </ButtonLink>
  ) : null;

  return (
    <>
      <PageHeader
        title="מוצרים"
        description="המוצרים והשירותים שהעסק מוכר, עם המחיר, היחידה והמע״מ של כל אחד."
        actions={
          <>
            {/* LIB-01: the content library (catalogs, price lists, presentations), in every plan */}
            <ButtonLink href={libraryPath(orgId)} variant="secondary">
              ספריית תוכן
            </ButtonLink>
            {/* PL-01: the further price lists, readable by everyone, when the plan holds them */}
            {hasPriceLists ? (
              <ButtonLink href={priceListsPath(orgId)} variant="secondary">
                מחירונים
              </ButtonLink>
            ) : null}
            {showBulkPrices ? (
              <ButtonLink href={`${productsPath(orgId)}/bulk-prices`} variant="secondary">
                עדכון מחירים גורף
              </ButtonLink>
            ) : null}
            {newButton || exportAllowed ? (
              <>
              {/* PRD-05: import through the import wizard (the export with the list's filters is in the toolbar, issue #30) */}
              {canImportProducts ? (
                <ButtonLink href={`${paths.importNew(orgId)}?entity=product`} variant="secondary">
                  ייבוא
                </ButtonLink>
              ) : null}
              {newButton}
              </>
            ) : null}
          </>
        }
      />

      {/* issue #30: one toolbar row on a computer (search and filters, then the advanced filter, columns and export), the
          top of the table's card; the saved views in the same card under it */}
      <ListTools
        active={[categoryId, kind, status, filter.tree].filter(Boolean).length}
        search={
          <Form action={productsPath(orgId)} role="search" className="flex flex-wrap items-end gap-2">
            {/* the advanced filter stays when the search or a select changes */}
            {filterParam ? <input type="hidden" name="f" value={filterParam} /> : null}
            <TextField
              label="חיפוש מוצרים"
              hideLabel
              name="q"
              type="search"
              placeholder='חיפוש לפי שם, מק"ט או ברקוד'
              defaultValue={search}
              className="min-w-0 flex-[1_1_14rem] sm:max-w-md"
            />
            {categories.length > 0 ? (
              <SelectField label="קטגוריה" hideLabel name="category" defaultValue={categoryId ?? ""} className="flex-[1_1_9rem] sm:max-w-56">
                <option value="">כל הקטגוריות</option>
                {categoryOptions(categories).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </SelectField>
            ) : null}
            <SelectField label="סוג" hideLabel name="kind" defaultValue={kind ?? ""} className="flex-[1_1_8rem] sm:max-w-44">
              <option value="">כל הסוגים</option>
              {PRODUCT_KINDS.map((value) => (
                <option key={value} value={value}>
                  {PRODUCT_KIND_LABELS[value]}
                </option>
              ))}
            </SelectField>
            <SelectField label="מצב" hideLabel name="status" defaultValue={status} className="flex-[1_1_8rem] sm:max-w-44">
              <option value="">פעילים ולא פעילים</option>
              {PRODUCT_STATUS_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {STATUS_LABELS[value]}
                </option>
              ))}
            </SelectField>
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
            objectType="product"
            listPath={productsPath(orgId)}
            views={views}
            activeViewId={activeView?.id ?? null}
            current={{ ...kept, f: filterParam ?? undefined }}
            currentSort={sortValue(sort)}
            currentColumns={shownColumns}
            teams={viewData.teams}
            canSave={context.role !== "viewer"}
            canShare={context.role === "owner" || context.role === "admin"}
          />
        </div>
        <div className="flex flex-wrap items-start gap-2 md:ms-auto md:justify-end">
          <AdvancedFilter fields={filter.fields} current={filter.tree} skipped={filter.skipped} listPath={productsPath(orgId)} keep={kept} />
          {activeView?.config.columns ? (
            <p className="py-2 text-sm text-ink-soft">העמודות לפי התצוגה &quot;{activeView.name}&quot;</p>
          ) : (
            <ColumnsPanel orgId={orgId} object="product" catalog={listColumns.catalog} columns={listColumns.columns} saved={listColumns.saved} />
          )}
          {exportAllowed ? <ExportMenu href={exportHref(productsPath(orgId), listHref(1, sortValue(sort)))} /> : null}
        </div>
      </ListTools>

      {products.length > 0 ? (
        <>
          <ul aria-label="מוצרים" className="md:hidden">
            {products.map((product) => {
              const suffix = billingSuffix(product.billing);
              return (
                <li key={product.id} className="mb-2 rounded-lg border border-line bg-surface">
                  <Link href={productPath(orgId, product.id)} className="flex items-start gap-3 px-4 py-3">
                    {images.get(product.id) ? (
                      // eslint-disable-next-line @next/next/no-img-element -- a one-minute signed link of the private bucket, made for this page
                      <img src={images.get(product.id)?.url} alt="" className="size-12 shrink-0 rounded-md border border-line object-cover" />
                    ) : null}
                    <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words text-ink">{product.name}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-soft">
                      <ProductStatusBadge product={product} />
                      <span>{PRODUCT_KIND_LABELS[product.kind]}</span>
                      <span>
                        {productPriceText(product)}
                        {suffix ? ` · ${suffix}` : ""}
                      </span>
                      {product.categoryId && categoryLabels.get(product.categoryId) ? <span>{categoryLabels.get(product.categoryId)}</span> : null}
                    </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <div data-list-body="" className="hidden md:block">
            <ProductsTable
              orgId={orgId}
              products={products}
              columns={shownColumns}
              catalog={listColumns.catalog}
              fields={listColumns.fields}
              images={images}
              categoryLabels={categoryLabels}
              categories={categoryOptions(categories).map((option) => ({ value: option.id, label: option.label }))}
              unitNames={unitNames}
              sort={sort}
              sortHref={sortHref}
              canEdit={canEdit}
              exportPath={exportAllowed ? `${productsPath(orgId)}/export` : null}
            />
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-line bg-surface">
          {filtered ? (
            <EmptyState
              kind="search"
              title="לא נמצאו מוצרים"
              description="אין מוצרים שמתאימים לחיפוש או לסינון. מוצרים בארכיון מופיעים רק כשבוחרים &quot;בארכיון&quot;."
              action={
                <ButtonLink href={productsPath(orgId)} variant="secondary">
                  ניקוי הסינון
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState
              icon={<TagIcon />}
              title="עוד אין מוצרים"
              description={canEdit ? "מוסיפים כאן את המוצרים והשירותים של העסק, ומהם בונים אחר כך הצעות מחיר." : "בעלי העסק ומנהלי המערכת מוסיפים כאן את המוצרים והשירותים."}
              action={newButton}
            />
          )}
        </div>
      )}

      <Pagination page={page} hasMore={hasMore} hrefFor={hrefFor} />
    </>
  );
}
