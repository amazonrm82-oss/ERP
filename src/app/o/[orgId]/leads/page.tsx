import type { Metadata } from "next";
import Link from "next/link";

import { ListTools } from "@/components/list-tools";
import { Pagination } from "@/components/ui/pagination";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { PlusIcon, InboxIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { getDoNotCall } from "@/features/do-not-call/queries";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { ScreenMoreMenu } from "@/features/guide/components/screen-more-menu";
import { inlineEditing } from "@/features/inline-edit/server";
import { activeReasonNames } from "@/features/disqualify-reasons/queries";
import { LeadPeek } from "@/features/lead-peek/components/lead-peek";
import { peekLinks } from "@/features/lead-peek/model";
import { LeadCards } from "@/features/leads/components/lead-cards";
import { LeadFilters, LeadPhoneFilters } from "@/features/leads/components/lead-filters";
import { LeadsBoard } from "@/features/leads/components/leads-board";
import { getScoreNumbers } from "@/features/data-quality/queries";
import { LeadsTable } from "@/features/leads/components/leads-table";
import { getLeadBoard, getLeadLookups, LEAD_DEFAULT_SORT, LEAD_SORT_COLUMNS, listLeads } from "@/features/leads/queries";
import { OwnerSortNote } from "@/features/list-sort/components/owner-sort-note";
import { CUSTOM_PREFIX, resolveColumns } from "@/features/list-columns/columns";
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
import { SaveAsSegment } from "@/features/segments/components/segment-forms";
import { canWriteSegments } from "@/features/segments/model";
import { segmentsPath } from "@/features/segments/paths";
import { staticSegmentOptions } from "@/features/segments/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { byGender, waitingPlural } from "@/features/terminology/terms";
import { whatsappListContext } from "@/features/whatsapp/templates";
import { listTags } from "@/features/tags/queries";
import { SavedViewsBar } from "@/features/views/components/saved-views-bar";
import { viewChips } from "@/features/views/server";
import { cn } from "@/lib/cn";
import { isUuid, paths } from "@/lib/paths";
import { firstParam, parsePage } from "@/lib/search";
import { nextSort, parseSort, sortValue, type CustomSortKey, type Sort } from "@/lib/sort";

export async function generateMetadata({ params }: { params: Promise<{ orgId: string }> }): Promise<Metadata> {
  // FLD-10: the business's own word
  return { title: (await getOrgTerms((await params).orgId)).lead.plural };
}

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function LeadsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const context = await getOrgContext(orgId);
  // FLD-10: the business's own words
  const terms = await getOrgTerms(orgId);
  const { lead, contact, deal } = terms;
  // PRM-01: extra permissions (export)
  const granted = await getMyPermissions(orgId);
  const { canWrite } = context;

  const search = firstParam(query.q).trim();
  const statusParam = firstParam(query.status);
  const statusId = isUuid(statusParam) ? statusParam : null;
  const tagParam = firstParam(query.tag);
  const tagId = isUuid(tagParam) ? tagParam : null;
  const page = parsePage(query.page);
  const boardView = firstParam(query.view) === "board";
  // FXC-09: the columns and the filter's choices load side by side; prepareListFilter reuses the same reads
  const [listColumns] = await Promise.all([getListColumns(orgId, "lead"), startListFilterLookups(orgId, "lead")]);
  // the advanced filter (LST-05), checked against the list's fields
  const filter = await prepareListFilter(orgId, "lead", firstParam(query.f), context.user.id, listColumns.fields);
  const filterParam = filter.tree ? JSON.stringify(filter.tree) : null;
  // any column the list can show sorts, custom fields included (LST-02, LST-03)
  const sortKeys = [...Object.keys(LEAD_SORT_COLUMNS), ...listColumns.fields.filter(sortableField).map((f) => `${CUSTOM_PREFIX}${f.key}`)] as Array<
    keyof typeof LEAD_SORT_COLUMNS | CustomSortKey
  >;
  const requestedSort = parseSort(firstParam(query.sort), sortKeys, LEAD_DEFAULT_SORT as Sort<(typeof sortKeys)[number]>);

  // SEG-01: owners, admins and managers save filters as segments and add rows to hand-picked ones
  const segmentWriter = canWriteSegments(context.role, canWrite);
  const [editing, lookups, tags, viewData, list, board, reasons, segmentOptions] = await Promise.all([
    inlineEditing(orgId, context),
    getLeadLookups(orgId),
    listTags(orgId),
    viewChips(orgId, "lead", context),
    boardView ? null : listLeads(orgId, { search, statusId, tagId, page, sort: requestedSort, computedSort: computedSortColumns(listColumns.fields), filter: filter.logic }),
    boardView ? getLeadBoard(orgId, { search, tagId, filter: filter.logic }) : null,
    canWrite ? activeReasonNames(orgId) : [],
    segmentWriter && !boardView ? staticSegmentOptions(orgId, "lead") : null,
  ]);
  const leads = list?.leads ?? [];
  // CNS-12: the phone cards' call buttons ask first for a marked number
  const doNotCall = await getDoNotCall(orgId, "lead", leads.filter((lead) => lead.phoneE164).map((lead) => lead.id));
  const hasMore = list?.hasMore ?? false;
  // OPS-09: the sort the list was read with (a large list falls back from the owner sort)
  const sort = list?.sort ?? requestedSort;

  const isFiltered = search !== "" || statusId !== null || tagId !== null || filter.tree !== null;
  // the same filters in the other view (the board has no status filter)
  const viewHref = (target: "table" | "board") => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (tagId) next.set("tag", tagId);
    if (target === "table" && statusId) next.set("status", statusId);
    if (target === "table" && sortValue(sort) !== sortValue(LEAD_DEFAULT_SORT)) next.set("sort", sortValue(sort));
    if (filterParam) next.set("f", filterParam);
    if (target === "board") next.set("view", "board");
    const suffix = next.toString();
    return suffix ? `${paths.leads(orgId)}?${suffix}` : paths.leads(orgId);
  };
  const views = viewData.chips;
  // a saved view in use (LST-04): its columns replace the user's own while it is open
  const activeView = views.find((view) => view.id === firstParam(query.sv)) ?? null;
  const shownColumns = activeView?.config.columns ? resolveColumns("lead", activeView.config.columns, listColumns.catalog) : listColumns.columns;
  // DQL-01: scores only when the column is shown
  const completeness = shownColumns.some((c) => c.key === "completeness") && leads.length > 0 ? await getScoreNumbers(orgId, "lead", leads.map((l) => l.id)) : undefined;

  const listHref = (target: number, sortParam: string) => {
    const next = new URLSearchParams();
    if (search) next.set("q", search);
    if (statusId) next.set("status", statusId);
    if (tagId) next.set("tag", tagId);
    if (sortParam !== sortValue(LEAD_DEFAULT_SORT)) next.set("sort", sortParam);
    if (filterParam) next.set("f", filterParam);
    if (activeView) next.set("sv", activeView.id);
    if (target > 1) next.set("page", String(target));
    const suffix = next.toString();
    return suffix ? `${paths.leads(orgId)}?${suffix}` : paths.leads(orgId);
  };
  const hrefFor = (target: number) => listHref(target, sortValue(sort));
  // a new sort starts again from the first page; dates start with the newest, the score (LEAD-05) with the highest
  const sortHref = (key: string) =>
    listHref(1, sortValue(nextSort(sort, key as (typeof sortKeys)[number], key !== "created" && key !== "last_contact" && key !== "score")));

  // UX-01: a row or card opens the side panel (?peek=); the open lead's own name opens its full page
  const peek = peekLinks(orgId, paths.leads(orgId), query);
  const peekFor = peek.hrefFor;

  const newLeadButton = canWrite ? (
    <ButtonLink href={paths.leadNew(orgId)}>
      <PlusIcon className="size-4.5" />
      {lead.newOne}
    </ButtonLink>
  ) : null;

  return (
    <>
      <PageHeader
        title={lead.plural}
        description={`${lead.plural} שעוד לא סוננו. כשמתאים, ממירים ל${contact.singular} ול${deal.singular}.`}
        actions={
          <>
            {/* a phone keeps one main button: the waiting leads and the "?" go into "…", segments into "סינון ותצוגה" */}
            <span className="hidden md:contents">
              <ButtonLink href={paths.leadsWaiting(orgId)} variant="secondary">
                {waitingPlural(lead)}
              </ButtonLink>
              <ButtonLink href={segmentsPath(orgId)} variant="secondary">
                סגמנטים
              </ButtonLink>
            </span>
            {newLeadButton}
            <span className="hidden md:contents">
              <ScreenHelp orgId={orgId} screen="leads" />
            </span>
            <span className="contents md:hidden">
              <ScreenMoreMenu orgId={orgId} screen="leads" links={[{ href: paths.leadsWaiting(orgId), label: waitingPlural(lead) }]} />
            </span>
          </>
        }
      />
      <OwnerSortNote show={list?.ownerSortFellBack ?? false} />

      {/* issue #30: one toolbar row on a computer (search and filters, then the advanced filter, columns, export and the
          table/board switch), the top of the table's card; the saved views sit in the same card under it */}
      <ListTools
        active={(filter.tree ? 1 : 0) + (statusId ? 1 : 0) + (tagId ? 1 : 0)}
        search={<LeadFilters orgId={orgId} statuses={lookups.statuses} tags={tags} search={search} statusId={statusId ?? ""} tagId={tagId ?? ""} board={boardView} />}
      >
        {/* the phone's status and tag filter and the segments link (hidden from md up, where they stay where they were) */}
        <LeadPhoneFilters orgId={orgId} statuses={lookups.statuses} tags={tags} search={search} statusId={statusId ?? ""} tagId={tagId ?? ""} board={boardView} />
        <ButtonLink href={segmentsPath(orgId)} variant="secondary" className="self-start md:hidden">
          סגמנטים
        </ButtonLink>
        <div className="md:order-last md:basis-full [&>div]:mb-0">
          <SavedViewsBar
            orgId={orgId}
            objectType="lead"
            listPath={paths.leads(orgId)}
            views={views}
            activeViewId={activeView?.id ?? null}
            current={{ q: search || undefined, f: filterParam ?? undefined, status: statusId ?? undefined, tag: tagId ?? undefined }}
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
            ai={(await aiFilterOffered(orgId)) ? { orgId, object: "lead" } : undefined}
            listPath={paths.leads(orgId)}
            keep={Object.fromEntries(
              Object.entries({ q: search, status: boardView ? "" : (statusId ?? ""), tag: tagId ?? "", view: boardView ? "board" : "" }).filter(([, v]) => v),
            )}
          />
          {segmentWriter && filter.tree ? <SaveAsSegment orgId={orgId} objectType="lead" filter={filter.tree} /> : null}
          {boardView ? null : activeView?.config.columns ? (
            <p className="py-2 text-sm text-ink-soft">העמודות לפי התצוגה &quot;{activeView.name}&quot;</p>
          ) : (
            <ColumnsPanel orgId={orgId} object="lead" catalog={listColumns.catalog} columns={listColumns.columns} saved={listColumns.saved} />
          )}
          {canExport(context.role, granted) ? <ExportMenu href={exportHref(paths.leads(orgId), listHref(1, sortValue(sort)))} /> : null}
          <nav aria-label="תצוגה" className="flex gap-1 rounded-md border border-line bg-surface p-1">
            {(
              [
                { key: "table", label: "טבלה" },
                { key: "board", label: "לוח" },
              ] as const
            ).map((option) => {
              const active = (option.key === "board") === boardView;
              return (
                <Link
                  key={option.key}
                  href={viewHref(option.key)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded px-3 py-1.5 text-md",
                    active ? "bg-accent-soft font-semibold text-accent-strong" : "text-ink-soft hover:bg-canvas",
                  )}
                >
                  {option.label}
                </Link>
              );
            })}
          </nav>
        </div>
      </ListTools>

      {board ? (
        <LeadsBoard orgId={orgId} board={board} canWrite={canWrite} reasons={reasons} peek={peek.rows} />
      ) : leads.length > 0 ? (
        <>
          <LeadCards orgId={orgId} hrefFor={peekFor} leads={leads} statuses={lookups.statuses} showScore={shownColumns.some((c) => c.key === "score")} className="md:hidden" whatsapp={whatsappListContext(context)} canWrite={canWrite} timeZone={context.org.timeZone} doNotCall={doNotCall} />
          <div data-list-body="" className="hidden md:block">
            <LeadsTable
              orgId={orgId}
              leads={leads}
              statuses={lookups.statuses}
              sources={lookups.sources}
              columns={shownColumns}
              catalog={listColumns.catalog}
              fields={await withFieldRefs(orgId, listColumns.fields, leads.map((row) => row.customFields))}
              sort={sort}
              sortHref={sortHref}
              ownerSortBlocked={list?.ownerSortBlocked ?? false}
              editing={editing}
              tags={tags}
              reasons={reasons}
              completeness={completeness}
              whatsapp={whatsappListContext(context)}
              segments={segmentOptions}
              canWrite={canWrite}
              nameHref={peekFor}
              peekId={peek.peekId}
            />
          </div>
        </>
      ) : (
        <div className="rounded-lg border border-line bg-surface">
          {isFiltered || page > 1 ? (
            <EmptyState kind="search"
              title={`לא נמצאו ${lead.plural}`}
              description={`אין ${lead.plural} ${byGender(lead, "שמתאימים", "שמתאימות")} לחיפוש או לסינון. נסו מילה אחרת או נקו את הסינון.`}
              action={
                <ButtonLink href={paths.leads(orgId)} variant="secondary">
                  ניקוי הסינון
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState icon={<InboxIcon />}
              title={`עוד אין ${lead.plural}`}
              description={`כאן יופיעו כל ${lead.thePlural} ${byGender(lead, "החדשים", "החדשות")}, עם מקור, סטטוס ואחראי. אפשר להתחיל בהוספת ${lead.theSingular} ${byGender(lead, "הראשון", "הראשונה")}.`}
              action={newLeadButton}
            />
          )}
        </div>
      )}

      {board ? null : <Pagination page={page} hasMore={hasMore} hrefFor={hrefFor} />}

      <LeadPeek
        orgId={orgId}
        context={context}
        links={peek}
        listIds={board ? board.statuses.flatMap((status) => board.cards.filter((card) => card.statusId === status.id).map((card) => card.id)) : leads.map((row) => row.id)}
        listPath={paths.leads(orgId)}
      />
    </>
  );
}
