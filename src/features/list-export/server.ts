import "server-only";

import { computedSortColumns } from "@/features/computed-fields/config";
import { sourceLine } from "@/features/attribution/source";
import { getCreditNumbers } from "@/features/allocations/queries";
import type { DebtNumbers } from "@/features/balances/debt";
import { PARTIAL_MONEY_TEXT } from "@/features/balances/money-columns";
import { getDebtNumbers } from "@/features/balances/queries";
import { getCustomerNumbers, type CustomerNumbers } from "@/features/customer-status/queries";
import { CUSTOMER_STATUS_LABELS } from "@/features/customer-status/status";
import { listCompanies, COMPANY_DEFAULT_SORT, COMPANY_SORT_COLUMNS } from "@/features/companies/queries";
import { contactDisplayName } from "@/features/contacts/display";
import { channelLabel, localeLabel } from "@/features/contacts/preferences";
import { DEAL_STATUS } from "@/features/deals/display";
import { BILLING_KIND_LABELS, billingKindOf, recurringText } from "@/features/deals/recurring";
import { DEAL_DEFAULT_SORT, DEAL_SORT_COLUMNS, getPipeline, listDeals } from "@/features/deals/queries";
import { CONTACT_DEFAULT_SORT, CONTACT_SORT_COLUMNS, listContacts } from "@/features/contacts/queries";
import { withFieldRefs } from "@/features/custom-fields/refs";
import { asCustomValues, sortableField } from "@/features/custom-fields/types";
import { displayCustomFields } from "@/features/custom-fields/values";
import { getScoreNumbers } from "@/features/data-quality/queries";
import { leadDisplayName } from "@/features/leads/display";
import { getLeadLookups, LEAD_DEFAULT_SORT, LEAD_SORT_COLUMNS, listLeads } from "@/features/leads/queries";
import { OWNER_SORT_KEY } from "@/features/list-sort/owner-sort";
import { CUSTOM_PREFIX, CUSTOMER_COLUMNS, DEBT_COLUMNS, offeredSortKeys, resolveColumns, type ColumnChoice, type ListObject } from "@/features/list-columns/columns";
import { getListColumns, type ListColumns } from "@/features/list-columns/queries";
import { prepareListFilter } from "@/features/list-filters/prepare";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { getOrgContext } from "@/features/shell/queries";
import { listTasks, TASK_DEFAULT_SORT, TASK_SORT_COLUMNS, type TaskSortKey } from "@/features/tasks/queries";
import { viewChips } from "@/features/views/server";
import { csvText } from "@/lib/csv";
import type { Json } from "@/lib/database.types";
import { formatDate, formatDateTime, formatMoney, zoneDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { parseSort, sortValue, type CustomSortKey, type Sort } from "@/lib/sort";
import { createClient } from "@/lib/supabase/server";
import { xlsxFile } from "@/lib/xlsx";
import { readAllPages, readAllPagesByIds } from "@/lib/paged-read";
import { RECORDS_SHEET_MAX } from "@/features/report-builder/export-file";
import { must } from "@/lib/db-read";
import { RECORD_TYPES } from "@/lib/record-types";

// Exporting a list (LST-08): the rows the list shows with its filters, search
// and sort (or only the rows picked in it), in the columns the user sees, as
// CSV or Excel. Read with the user's session, so RLS decides as on screen;
// for owners, admins and team managers only, and written to the audit log first.

// past this, the full export (settings) is the tool
const MAX_ROWS = 50000;
const MAX_PICKED = 100;
// PAY-03 / BAL-02: a payment recorder who is not an owner or admin gets the money columns worked out for each row
// (public.customer_money_columns, about 0.5 s per 200 rows on a large business), so such an export stops at 5,000 rows
export const MAX_ROWS_PAGE_MONEY = 5000;
export const PAGE_MONEY_TOO_MANY = `בייצוא עם עמודות יתרת זכות או חוב אפשר עד ${MAX_ROWS_PAGE_MONEY.toLocaleString("he-IL")} שורות. צמצמו בסינון, או הסירו את העמודות האלה מהתצוגה.`;

const TASK_STATUS_LABELS = { open: "פתוחה", done: "הושלמה", cancelled: "בוטלה" } as const;
const PRIORITY_LABELS: Record<number, string> = { 1: "גבוהה", 2: "רגילה", 3: "נמוכה" };

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

// a row as the export needs it: its id, its name, the built-in cells, and its custom fields
type ExportRow = { id: string; name: string; cells: Record<string, string | null>; customFields: Json };

type ExportObject = Exclude<ListObject, "product" | "quote" | "document" | "payment">;

// the list options a reader passes on to the list query (filters, search, sort, or picked ids)
type ReaderOptions = {
  search: string;
  tagId?: string | null;
  page: number;
  sort: Sort<CustomSortKey>;
  computedSort?: Record<string, string>;
  filter?: string | null;
  ids?: string[];
};

type ReaderContext = {
  columns: ColumnChoice[];
  // the deals table's pipeline, or null for deals read by id across pipelines (RPT-04's records sheet)
  pipelineId: string | null;
  stages: Array<{ id: string; name: string }>;
  options: ReaderOptions;
  leadStatusId: string | null;
  taskOwnerId: string | null;
  taskSort: Sort<TaskSortKey>;
  // PAY-03 / BAL-02: rows from this index on are past the export's cap and are thrown away, so their money is not read
  moneyRowCap?: number;
};

/** A reader of export rows, one page at a time (`readAllPages`), with the user's session. */
function makeExportReader(orgId: string, object: ExportObject, ctx: ReaderContext): (from: number, to: number) => Promise<ExportRow[]> {
  const options = ctx.options;
  let lookupsRead = false;
  let statusName = new Map<string, string>();
  let sourceName = new Map<string, string>();
  const stageName = new Map(ctx.stages.map((s) => [s.id, s.name]));
  const created = (iso: string) => formatDate(iso);
  // DQL-01: the completeness column is read only when it is exported
  const withScores = ctx.columns.some((column) => column.key === "completeness");
  const percent = (score: number | undefined) => (score === undefined ? null : `${score}%`);
  // PAY-03: the credit column is read only when it is exported (in the catalog only for people who see money)
  const withCredit = ctx.columns.some((column) => column.key === "credit");
  const moneyCap = ctx.moneyRowCap ?? Infinity;
  // BAL-02: the debt columns are read only when one is exported (in the catalog only for people who see balances)
  const withDebt = ctx.columns.some((column) => DEBT_COLUMNS.includes(column.key));
  const money = (value: number | "partial" | undefined) => (value === undefined ? null : value === "partial" ? PARTIAL_MONEY_TEXT : formatMoney(value));
  // PAY-03 / BAL-02: a payment recorder's row whose customer has a row they do not read is "partial" (no figure)
  const debtPart = (value: DebtNumbers | "partial" | undefined, part: "open" | "overdue") => money(value === undefined || value === "partial" ? value : value[part]);
  // CON-11: the customer status and value are read only when one of them is exported
  const withCustomer = ctx.columns.some((column) => CUSTOMER_COLUMNS.includes(column.key));
  const customerCells = (value: CustomerNumbers | undefined) => ({
    customer_status: value?.status ? CUSTOMER_STATUS_LABELS[value.status] : null,
    customer_value: value?.value === null || value?.value === undefined ? null : formatMoney(value.value),
  });

  // one page of the list as export rows; read page after page until a short page (RVW-2: a read
  // returns at most 1,000 rows, so asking for more and stopping when fewer came back lost rows)
  return async (from: number, to: number): Promise<ExportRow[]> => {
    if (object === "lead" && !lookupsRead) {
      const lookups = await getLeadLookups(orgId);
      lookupsRead = true;
      statusName = new Map(lookups.statuses.map((s) => [s.id, s.name]));
      sourceName = new Map(lookups.sources.map((s) => [s.id, s.name]));
    }
    const chunk = { from, size: to - from + 1 };
    const rows: ExportRow[] = [];
    if (object === "lead") {
      const page = await listLeads(orgId, { ...options, statusId: ctx.leadStatusId, chunk });
      const scores = withScores ? await getScoreNumbers(orgId, "lead", page.leads.map((lead) => lead.id)) : null;
      for (const lead of page.leads) {
        rows.push({
          id: lead.id,
          name: leadDisplayName(lead),
          customFields: lead.customFields,
          cells: {
            phone: lead.phone,
            email: lead.email,
            company: lead.companyName,
            status: statusName.get(lead.statusId) ?? null,
            source: lead.sourceId ? (sourceName.get(lead.sourceId) ?? null) : null,
            last_source: sourceLine(lead.lastSourceId ? (sourceName.get(lead.lastSourceId) ?? null) : null, lead.lastCampaign ?? null),
            last_inquiry: lead.lastSourceAt ? created(lead.lastSourceAt) : null,
            owner: lead.ownerName,
            last_contact: lead.lastContactedAt ? created(lead.lastContactedAt) : null,
            product: lead.requestedProductName ?? null,
            branch: lead.branchName ?? null,
            created: created(lead.createdAt),
            original_created: lead.originalCreatedOn ? formatDate(lead.originalCreatedOn) : null,
            completeness: percent(scores?.get(lead.id)),
            score: lead.score === undefined ? null : String(lead.score),
          },
        });
      }
    } else if (object === "contact") {
      const page = await listContacts(orgId, { ...options, chunk });
      const scores = withScores ? await getScoreNumbers(orgId, "contact", page.contacts.map((contact) => contact.id)) : null;
      const credits = withCredit && from < moneyCap ? await getCreditNumbers(orgId, "contacts", page.contacts.map((contact) => contact.id)) : null;
      const debts = withDebt && from < moneyCap ? await getDebtNumbers(orgId, "contacts", page.contacts.map((contact) => contact.id)) : null;
      const customers = withCustomer ? await getCustomerNumbers(orgId, "contacts", page.contacts.map((contact) => contact.id)) : null;
      for (const contact of page.contacts) {
        rows.push({
          id: contact.id,
          name: contactDisplayName(contact),
          customFields: contact.customFields,
          cells: {
            phone: contact.phone,
            email: contact.email,
            job_title: contact.jobTitle,
            company: contact.companyName,
            type: contact.typeName,
            locale: localeLabel(contact.preferredLocale),
            channel: channelLabel(contact.preferredChannel),
            source: contact.sourceName ?? null,
            campaign: contact.campaign ?? null,
            last_source: sourceLine(contact.lastSourceName ?? null, contact.lastCampaign ?? null),
            last_inquiry: contact.lastSourceAt ? created(contact.lastSourceAt) : null,
            owner: contact.ownerName,
            created: created(contact.createdAt),
            original_created: contact.originalCreatedOn ? formatDate(contact.originalCreatedOn) : null,
            completeness: percent(scores?.get(contact.id)),
            credit: money(credits?.get(contact.id)),
            debt: debtPart(debts?.get(contact.id), "open"),
            overdue_debt: debtPart(debts?.get(contact.id), "overdue"),
            ...customerCells(customers?.get(contact.id)),
          },
        });
      }
    } else if (object === "deal") {
      const page = await listDeals(orgId, { ...options, pipelineId: ctx.pipelineId, chunk });
      for (const deal of page.deals) {
        rows.push({
          id: deal.id,
          name: deal.name,
          customFields: deal.customFields,
          cells: {
            amount: formatMoney(deal.amountAgorot),
            stage: stageName.get(deal.stageId) ?? null,
            status: DEAL_STATUS[deal.status].label,
            contact: deal.contactName,
            company: deal.companyName,
            owner: deal.ownerName,
            branch: deal.branchName ?? null,
            expected_close: deal.expectedCloseDate ? formatDate(deal.expectedCloseDate) : null,
            billing_kind: BILLING_KIND_LABELS[billingKindOf(deal.billingKind)],
            recurring_amount: recurringText(deal.billingKind, deal.recurringAmountAgorot),
            recurring_start: deal.recurringStartDate ? formatDate(deal.recurringStartDate) : null,
            renewal: deal.renewalDate ? formatDate(deal.renewalDate) : null,
            created: created(deal.createdAt),
            original_created: deal.originalCreatedOn ? formatDate(deal.originalCreatedOn) : null,
          },
        });
      }
    } else if (object === "task") {
      const page = await listTasks(orgId, { ...options, ownerId: ctx.taskOwnerId, sort: ctx.taskSort, chunk });
      for (const task of page.tasks) {
        rows.push({
          id: task.id,
          name: task.title,
          customFields: {},
          cells: {
            due: task.dueAt ? formatDateTime(task.dueAt) : null,
            type: task.typeName,
            status: TASK_STATUS_LABELS[task.status],
            priority: PRIORITY_LABELS[task.priority] ?? null,
            related: task.related?.name ?? null,
            parent: task.parent ? (task.parent.title ?? "משימה") : null,
            owner: task.ownerName,
            created: created(task.createdAt),
          },
        });
      }
    } else {
      const page = await listCompanies(orgId, { ...options, chunk });
      const credits = withCredit && from < moneyCap ? await getCreditNumbers(orgId, "companies", page.companies.map((company) => company.id)) : null;
      const debts = withDebt && from < moneyCap ? await getDebtNumbers(orgId, "companies", page.companies.map((company) => company.id)) : null;
      const customers = withCustomer ? await getCustomerNumbers(orgId, "companies", page.companies.map((company) => company.id)) : null;
      for (const company of page.companies) {
        rows.push({
          id: company.id,
          name: company.name,
          customFields: company.customFields,
          cells: {
            phone: company.phone,
            city: company.city,
            website: company.website,
            type: company.typeName,
            owner: company.ownerName,
            created: created(company.createdAt),
            original_created: company.originalCreatedOn ? formatDate(company.originalCreatedOn) : null,
            credit: money(credits?.get(company.id)),
            debt: debtPart(debts?.get(company.id), "open"),
            overdue_debt: debtPart(debts?.get(company.id), "overdue"),
            ...customerCells(customers?.get(company.id)),
          },
        });
      }
    }
    return rows;
  };
}

/** The header and cells of export rows in the given columns (record links and files by name, as this user may read them). */
async function renderExportRows(
  orgId: string,
  object: ExportObject,
  listColumns: ListColumns,
  columns: ColumnChoice[],
  rows: ExportRow[],
): Promise<{ header: string[]; body: string[][] }> {
  const labels = new Map(listColumns.catalog.map((column) => [column.key, column.label]));
  // FLD-06 part B: record links and files by name, as this user may read them
  const refFields = await withFieldRefs(orgId, listColumns.fields, rows.map((row) => row.customFields));
  const refFieldByKey = new Map(refFields.map((field) => [`${CUSTOM_PREFIX}${field.key}`, field]));
  const header = [object === "task" ? "כותרת" : "שם", ...columns.map((column) => labels.get(column.key) ?? column.key)];
  const body = rows.map((row) => [
    row.name,
    ...columns.map((column) => {
      const field = refFieldByKey.get(column.key);
      if (field) return displayCustomFields([field], asCustomValues(row.customFields))[0].text ?? "";
      return row.cells[column.key] ?? "";
    }),
  ]);
  return { header, body };
}

/**
 * The records behind a builder report, by id, in the type's default list columns (the same cells as the list export), read
 * with the user's own session (RLS decides; a row the user no longer reads is simply absent). Kept in the order of `ids`.
 */
export async function exportRecordsByIds(
  orgId: string,
  object: ExportObject,
  ids: string[],
): Promise<{ header: string[]; body: string[][]; rowIds: string[] }> {
  if (ids.length > RECORDS_SHEET_MAX) throw new Error("exportRecordsByIds: too many ids");
  const listColumns = await getListColumns(orgId, object);
  const columns = resolveColumns(object, null, listColumns.catalog);
  const stages =
    object === "deal" && ids.length > 0
      ? must(await (await createClient()).from("stages").select("id, name").eq("organization_id", orgId), "stages")
      : [];
  const defaultSort = { lead: LEAD_DEFAULT_SORT, contact: CONTACT_DEFAULT_SORT, company: COMPANY_DEFAULT_SORT, deal: DEAL_DEFAULT_SORT, task: TASK_DEFAULT_SORT }[object];
  const computedSort = computedSortColumns(listColumns.fields);
  const rows = await readAllPagesByIds(ids, async (slice, from, to) =>
    makeExportReader(orgId, object, {
      columns,
      pipelineId: null,
      stages,
      options: { search: "", page: 1, sort: defaultSort as unknown as Sort<CustomSortKey>, computedSort, ids: slice },
      leadStatusId: null,
      taskOwnerId: null,
      taskSort: TASK_DEFAULT_SORT,
    })(from, to),
  );
  const place = new Map(ids.map((id, index) => [id, index]));
  rows.sort((x, y) => (place.get(x.id) ?? 0) - (place.get(y.id) ?? 0));
  return { ...(await renderExportRows(orgId, object, listColumns, columns, rows)), rowIds: rows.map((row) => row.id) };
}

/** The keys of a type's default list columns (the records sheet's columns, owner (859) א). */
export function defaultListColumnKeys(object: ExportObject): string[] {
  return resolveColumns(object, null, []).map((column) => column.key);
}

// the product catalog, the quotes, documents and payments lists have their own exports (export-server.ts in each feature folder)
export async function exportList(request: Request, orgId: string, object: ExportObject): Promise<Response> {
  const context = await getOrgContext(orgId);
  // PRM-01: extra permissions (export)
  const granted = await getMyPermissions(orgId);
  if (!canExport(context.role, granted)) {
    return text("ייצוא מותר לבעלים, למנהלי מערכת, למנהלי צוות ולמי שקיבל הרשאת ייצוא.", 403);
  }
  const params = new URL(request.url).searchParams;
  const format = params.get("format") === "xlsx" ? "xlsx" : "csv";
  const picked = (params.get("ids") ?? "").split(",").filter(isUuid);
  if (picked.length > MAX_PICKED) {
    return text(`אפשר לייצא עד ${MAX_PICKED} רשומות נבחרות. לייצוא של יותר, השתמשו בסינון.`, 400);
  }
  const scope = params.has("ids") ? "selected" : "filtered";

  const listColumns = await getListColumns(orgId, object);
  // the deals table shows one pipeline; tasks are the user's own unless "who=all"
  const pipeline = object === "deal" ? await getPipeline(orgId, params.get("pipeline")) : null;
  if (object === "deal" && !pipeline) {
    return text("אין תהליך מכירה.", 404);
  }
  const taskOwner = object === "task" && params.get("who") !== "all" ? context.user.id : null;
  const filter = await prepareListFilter(orgId, object, params.get("f") ?? "", context.user.id, listColumns.fields, { stages: pipeline?.stages });
  const search = (params.get("q") ?? "").trim();
  const tagId = isUuid(params.get("tag") ?? "") ? params.get("tag") : null;
  const statusId = object === "lead" && isUuid(params.get("status") ?? "") ? params.get("status") : null;
  // FLD-12: a formula (and, for a full viewer, a roll-up) sorts by its stored value
  const computedSort = computedSortColumns(listColumns.fields);
  const sortColumns = { lead: LEAD_SORT_COLUMNS, contact: CONTACT_SORT_COLUMNS, company: COMPANY_SORT_COLUMNS, deal: DEAL_SORT_COLUMNS, task: TASK_SORT_COLUMNS }[object];
  const defaultSort = { lead: LEAD_DEFAULT_SORT, contact: CONTACT_DEFAULT_SORT, company: COMPANY_DEFAULT_SORT, deal: DEAL_DEFAULT_SORT, task: TASK_DEFAULT_SORT }[object];
  const sortKeys = [...offeredSortKeys(Object.keys(sortColumns), listColumns.catalog, listColumns.unsortable), ...listColumns.fields.filter(sortableField).map((f) => `${CUSTOM_PREFIX}${f.key}`)] as Array<CustomSortKey>;
  const requestedSort = parseSort(params.get("sort") ?? "", sortKeys, defaultSort as unknown as Sort<CustomSortKey>);
  // OPS-09: a list too large to sort by owner is not exported by owner either; its first page judges that once
  const judgedSort = async (): Promise<Sort<CustomSortKey>> => {
    const base = { search, tagId, page: 1, sort: requestedSort, computedSort, filter: filter.logic };
    const judged =
      object === "lead"
        ? (await listLeads(orgId, { ...base, statusId })).sort
        : object === "contact"
          ? (await listContacts(orgId, base)).sort
          : object === "deal"
            ? (await listDeals(orgId, { ...base, pipelineId: pipeline!.id })).sort
            : object === "task"
              ? (await listTasks(orgId, { ...base, ownerId: taskOwner, sort: requestedSort as unknown as Sort<TaskSortKey> })).sort
              : (await listCompanies(orgId, base)).sort;
    return judged as unknown as Sort<CustomSortKey>;
  };
  const sort = scope === "filtered" && (requestedSort.key as string) === OWNER_SORT_KEY ? await judgedSort() : requestedSort;

  // the columns of the open view, or the user's own
  const viewId = params.get("sv");
  const view = viewId ? (await viewChips(orgId, object, context)).chips.find((v) => v.id === viewId) : null;
  const columns = view?.config.columns ? resolveColumns(object, view.config.columns, listColumns.catalog) : listColumns.columns;

  // picked rows ignore the list's filters: they were picked on screen
  const options = scope === "selected" ? { search: "", page: 1, sort, computedSort, ids: picked } : { search, tagId, page: 1, sort, computedSort, filter: filter.logic };
  // PAY-03 / BAL-02: money columns a recorder sees per row cap the export (MAX_ROWS_PAGE_MONEY)
  const pageMoney = columns.some((column) => listColumns.unsortable.includes(column.key));
  const rowLimit = pageMoney ? MAX_ROWS_PAGE_MONEY : MAX_ROWS;
  const readPage = makeExportReader(orgId, object, {
    moneyRowCap: pageMoney ? MAX_ROWS_PAGE_MONEY : undefined,
    columns,
    pipelineId: pipeline?.id ?? null,
    stages: pipeline?.stages ?? [],
    options,
    leadStatusId: scope === "selected" ? null : statusId,
    taskOwnerId: scope === "selected" ? null : taskOwner,
    taskSort: sort as unknown as Sort<TaskSortKey>,
  });
  const { rows, complete } = await readAllPages(readPage, { limit: rowLimit });
  if (!complete && pageMoney) {
    return text(PAGE_MONEY_TOO_MANY, 413);
  }
  if (!complete) {
    return text(`ברשימה יותר מ-${MAX_ROWS.toLocaleString("he-IL")} שורות. צמצמו בסינון, או השתמשו בייצוא המלא בהגדרות.`, 413);
  }

  const { header, body } = await renderExportRows(orgId, object, listColumns, columns, rows);

  // the audit entry comes first: no entry, no file. log_list_export() keeps only the shape of the
  // filters (RVW-4): the search becomes "a search was used", the pipeline and view go as ids, and a
  // filter value only when it fits its operator
  const supabase = await createClient();
  const filters: Record<string, string | number> =
    scope === "selected"
      ? { picked: picked.length }
      : Object.fromEntries(
          Object.entries({
            q: search,
            tag: tagId ?? "",
            status: statusId ?? "",
            // only the conditions the list applied, and the sort it used (a real column key)
            f: filter.applied ? JSON.stringify(filter.applied) : "",
            sort: sortValue(sort),
            pipeline: pipeline?.id ?? "",
            who: object === "task" ? (taskOwner ? "mine" : "all") : "",
            view: view?.id ?? "",
          }).filter(([, value]) => value !== ""),
        );
  const { error } = await supabase.rpc("log_list_export", {
    p_org: orgId,
    p_object: object,
    p_format: format,
    p_rows: rows.length,
    p_scope: scope,
    p_filters: filters,
  });
  if (error) {
    return text(
      error.code === "42501" ? "ייצוא מותר לבעלים, למנהלי מערכת, למנהלי צוות ולמי שקיבל הרשאת ייצוא." : "לא הצלחנו להכין את הקובץ. נסו שוב.",
      error.code === "42501" ? 403 : 500,
    );
  }

  const filename = `${RECORD_TYPES[object].table}-${zoneDate(new Date())}.${format}`;
  if (format === "xlsx") {
    return new Response(xlsxFile(RECORD_TYPES[object].plural, header, body) as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  const lines = [header, ...body].map((values) => values.map((value) => csvText(value)).join(","));
  // BOM: Excel opens UTF-8 Hebrew correctly only with it
  return new Response(`﻿${lines.join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
  });
}
