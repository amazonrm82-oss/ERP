import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";

import { ListTools } from "@/components/list-tools";
import { Pagination } from "@/components/ui/pagination";
import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SearchIcon, CheckSquareIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { inlineEditing } from "@/features/inline-edit/server";
import { OwnerSortNote } from "@/features/list-sort/components/owner-sort-note";
import { resolveColumns } from "@/features/list-columns/columns";
import { ColumnsPanel } from "@/features/list-columns/components/columns-panel";
import { getListColumns } from "@/features/list-columns/queries";
import { ExportMenu, exportHref } from "@/features/list-export/components/export-menu";
import { aiFilterOffered } from "@/features/list-filters/ai-filter-offered";
import { AdvancedFilter } from "@/features/list-filters/components/advanced-filter";
import { prepareListFilter, startListFilterLookups } from "@/features/list-filters/prepare";
import { getCalendarSettings } from "@/features/calendar-days/queries";
import { DOCUMENT_TYPE_LABELS } from "@/features/documents/schema";
import { isIssuableType } from "@/features/invoicing/issue";
import { issueDocumentPath } from "@/features/invoicing/paths";
import { getInvoicingAccess } from "@/features/invoicing/queries";
import { listActivityTypes } from "@/features/activity-types/queries";
import { taskChoiceValue, taskKindLabel } from "@/features/activity-types/types";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { listMembers } from "@/features/settings/queries";
import { getSendingPauseQuiet } from "@/features/sending-pause/queries";
import { getOrgContext, type OrgContext } from "@/features/shell/queries";
import { NewTaskPanel } from "@/features/tasks/components/new-task-panel";
import { TaskForm } from "@/features/tasks/components/task-form";
import { remindOption } from "@/features/tasks/components/task-fields";
import { listChecklistSteps, listChecklistTemplates } from "@/features/task-checklists/queries";
import { TaskRow, type TaskRowView } from "@/features/tasks/components/task-row";
import { whatsappListContext } from "@/features/whatsapp/templates";
import { TasksTable } from "@/features/tasks/components/tasks-table";
import { listCoveringTasks, listOpenTeamTasks, listSubtasks, listTaskGroups, listTasks, listTaskTeams, taskTitles, TASK_DEFAULT_SORT, TASK_SORT_COLUMNS, type TaskItem } from "@/features/tasks/queries";
import { SavedViewsBar } from "@/features/views/components/saved-views-bar";
import { viewChips } from "@/features/views/server";
import { absenceLabel } from "@/features/work-hours/leave";
import { shortDay } from "@/lib/calendar-grid";
import { cn } from "@/lib/cn";
import { formatDateTime, formatNumber, zoneDate, zoneTime } from "@/lib/format";
import { paths } from "@/lib/paths";
import { firstParam, parsePage } from "@/lib/search";
import { nextSort, parseSort, sortValue } from "@/lib/sort";

export const metadata: Metadata = { title: "משימות" };

type Query = Record<string, string | string[] | undefined>;
type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Query>;
};

const tabClass = (active: boolean) =>
  cn(
    "-mb-px flex min-h-11 items-center border-b-2 px-3 text-md whitespace-nowrap",
    active ? "border-accent font-semibold text-accent-strong" : "border-transparent text-ink-soft hover:text-ink",
  );

/** Whose tasks ("mine" or everything the user sees), and list or table: shown above both views. */
function tasksViewHref(orgId: string, all: boolean, asTable: boolean) {
  const params = new URLSearchParams();
  if (all) params.set("who", "all");
  if (asTable) params.set("view", "table");
  const qs = params.toString();
  return qs ? `${paths.tasks(orgId)}?${qs}` : paths.tasks(orgId);
}

// the list / table switch
function TasksViewSwitch({ orgId, showAll, table, className }: { orgId: string; showAll: boolean; table: boolean; className?: string }) {
  return (
    <nav aria-label="תצוגה" className={cn("flex gap-1 rounded-md border border-line bg-surface p-1", className)}>
      {(
        [
          { key: "list", label: "רשימה", asTable: false },
          { key: "table", label: "טבלה", asTable: true },
        ] as const
      ).map((option) => (
        <Link
          key={option.key}
          href={tasksViewHref(orgId, showAll, option.asTable)}
          aria-current={option.asTable === table ? "page" : undefined}
          className={cn("rounded px-3 py-1.5 text-md", option.asTable === table ? "bg-accent-soft font-semibold text-accent-strong" : "text-ink-soft hover:bg-canvas")}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

// "שלי" / "כל המשימות שאני רואה"; the view switch beside them, unless the page puts it in its toolbar (the table, issue #30)
function TasksNav({ orgId, showAll, table, withSwitch = true }: { orgId: string; showAll: boolean; table: boolean; withSwitch?: boolean }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-2 border-b border-line">
      <nav aria-label="של מי המשימות">
        <ul className="flex gap-1">
          <li>
            <Link href={tasksViewHref(orgId, false, table)} aria-current={showAll ? undefined : "page"} className={tabClass(!showAll)}>
              שלי
            </Link>
          </li>
          <li>
            <Link href={tasksViewHref(orgId, true, table)} aria-current={showAll ? "page" : undefined} className={tabClass(showAll)}>
              כל המשימות שאני רואה
            </Link>
          </li>
        </ul>
      </nav>
      {withSwitch ? <TasksViewSwitch orgId={orgId} showAll={showAll} table={table} className="mb-1.5" /> : null}
    </div>
  );
}

const RELATED_LABEL = { lead: "לליד", contact: "לאיש הקשר", company: "לחברה", deal: "לעסקה" } as const;

function relatedHref(orgId: string, related: NonNullable<TaskItem["related"]>): string {
  switch (related.kind) {
    case "lead":
      return paths.lead(orgId, related.id);
    case "contact":
      return paths.contact(orgId, related.id);
    case "company":
      return paths.company(orgId, related.id);
    case "deal":
      return paths.deal(orgId, related.id);
  }
}

export default async function TasksPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const { user, canWrite } = context;
  const query = await searchParams;
  const showAll = firstParam(query.who) === "all";
  const openNew = firstParam(query.new) === "1";
  if (firstParam(query.view) === "table") {
    return <TasksTableView orgId={orgId} context={context} query={query} showAll={showAll} />;
  }

  const [groups, members, calendar, covering, teams, sendingPause] = await Promise.all([
    listTaskGroups(orgId, showAll ? null : user.id),
    listMembers(orgId),
    // HEB-02: always read, so every row's snooze label knows the rest days
    getCalendarSettings(orgId),
    // HEB-08: the open tasks of colleagues the user stands in for ("all" already shows them)
    showAll ? Promise.resolve([]) : listCoveringTasks(orgId, user.id, context.org.timeZone),
    // TASK-07: teams for "team, no owner" on the form, and the user's own teams
    listTaskTeams(orgId, user.id, context.role),
    // HEB-09: one read of the business's pause; a reminder task's line shows only while sending is still paused
    getSendingPauseQuiet(orgId),
  ]);
  // TASK-07: "mine" also shows the open tasks of the user's teams that nobody took yet ("all" has them in its groups)
  const teamTasks = showAll ? [] : await listOpenTeamTasks(orgId, teams.mine);
  // TASK-06: the steps of every task on the page, and the templates for "steps from a template"
  const shownTasks = [
    ...groups.overdue,
    ...groups.today,
    ...groups.upcoming,
    ...groups.undated,
    ...groups.done,
    ...covering.flatMap((group) => group.tasks),
    ...teamTasks,
  ];
  const shownTaskIds = shownTasks.map((task) => task.id);
  const [checklists, checklistTemplates, kinds, subtasks, parentTitles, invoicing] = await Promise.all([
    listChecklistSteps(orgId, [...new Set(shownTaskIds)]),
    canWrite ? listChecklistTemplates(orgId) : [],
    // TASK-08: the business's activity and task types
    listActivityTypes(orgId),
    // TASK-06 part B: the sub-tasks of the top-level tasks shown, and the titles of the parents of the sub-tasks shown
    listSubtasks(orgId, shownTasks.filter((task) => task.parentId === null).map((task) => task.id)),
    taskTitles(orgId, shownTasks.map((task) => task.parentId)),
    // DOC-18: who may issue, read only when an automation's prepare_document task is shown
    shownTasks.some((task) => task.documentPrepareType !== null) ? getInvoicingAccess(orgId) : null,
  ]);
  const templates = checklistTemplates.map((t) => ({ id: t.id, name: t.name }));
  // HEB-03: "in N business days" counts from today in the business's zone
  const today = zoneDate(new Date(), context.org.timeZone);
  const businessDays = { calendar, today };
  const assignees = members
    .filter((member) => member.status === "active" && member.role !== "viewer")
    .map((member) => ({ userId: member.userId, name: member.userId === user.id ? `${member.name} (אני)` : member.name }));

  // COL-04: the names a collection reminder's WhatsApp text fills in (null for someone who cannot write)
  const whatsapp = whatsappListContext(context);
  const view = (task: TaskItem, overdue: boolean): TaskRowView => {
    const due = task.dueAt ? new Date(task.dueAt) : null;
    return {
      id: task.id,
      title: task.title,
      done: task.completedAt !== null,
      overdue,
      dueText: task.dueAt ? formatDateTime(task.dueAt) : null,
      dueDate: due ? zoneDate(due) : null,
      dueTime: due ? zoneTime(due) : null,
      remind: remindOption(task.dueAt, task.remindAt),
      completedText: task.completedAt ? formatDateTime(task.completedAt) : null,
      ownerId: task.ownerId,
      ownerName: task.ownerName,
      taskType: task.taskType,
      kindLabel: taskKindLabel(task, kinds),
      kindChoice: taskChoiceValue(task, kinds),
      priority: task.priority,
      outcome: task.outcome,
      recurrence: task.recurrence,
      related: task.related ? { href: relatedHref(orgId, task.related), label: RELATED_LABEL[task.related.kind] } : null,
      checklist: checklists.get(task.id) ?? [],
      subtasks: (subtasks.get(task.id) ?? []).map((sub) => ({
        id: sub.id,
        title: sub.title,
        done: sub.status === "done",
        dueText: sub.dueAt ? formatDateTime(sub.dueAt) : null,
        overdue: sub.status === "open" && sub.dueAt !== null && zoneDate(new Date(sub.dueAt), context.org.timeZone) < today,
        ownerName: sub.ownerName,
      })),
      parent: task.parentId ? { id: task.parentId, title: parentTitles.get(task.parentId) ?? null } : null,
      collectionDocumentId: task.collectionDocumentId,
      collectionPaused: task.collectionPaused && sendingPause.paused,
      prepareDocument:
        invoicing?.canIssue && isIssuableType(task.documentPrepareType) && (task.related?.kind === "deal" || task.related?.kind === "contact")
          ? { href: issueDocumentPath(orgId, task.related.kind, task.related.id, task.documentPrepareType), label: DOCUMENT_TYPE_LABELS[task.documentPrepareType] }
          : null,
      teamTask:
        task.ownerId === null && task.teamId !== null && task.completedAt === null
          ? { teamName: teams.names.get(task.teamId) ?? "", canTake: teams.rights.has(task.teamId) }
          : null,
    };
  };

  const sections: Array<{ key: string; title: string; tasks: TaskItem[]; overdue?: boolean }> = [
    { key: "overdue", title: "באיחור", tasks: groups.overdue, overdue: true },
    { key: "today", title: "היום", tasks: groups.today },
    { key: "upcoming", title: "בהמשך", tasks: groups.upcoming },
    { key: "undated", title: "בלי תאריך", tasks: groups.undated },
  ];
  const openCount = sections.reduce((sum, section) => sum + section.tasks.length, 0);

  return (
    <>
      <PageHeader
        title="משימות"
        description={`${formatNumber(openCount)} משימות פתוחות.`}
        actions={<ScreenHelp orgId={orgId} screen="tasks" />}
      />

      <TasksNav orgId={orgId} showAll={showAll} table={false} />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          {groups.truncated ? (
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              מוצגות 300 המשימות הפתוחות הראשונות לפי תאריך יעד.
            </p>
          ) : null}
          {openCount === 0 ? (
            <div className="rounded-lg border border-line bg-surface">
              <EmptyState icon={<CheckSquareIcon />} title="אין משימות פתוחות" description="משימה חדשה מוסיפים בכפתור &quot;משימה חדשה&quot;. אפשר להטיל משימה גם על חבר צוות." />
            </div>
          ) : (
            sections
              .filter((section) => section.tasks.length > 0)
              .map((section) => (
                <Card key={section.key} aria-labelledby={`tasks-${section.key}`}>
                  <CardHeader id={`tasks-${section.key}`} title={`${section.title} (${formatNumber(section.tasks.length)})`} />
                  <ul className="divide-y divide-line">
                    {section.tasks.map((task) => (
                      <TaskRow
                        key={`${task.id}-${task.dueAt}-${task.remindAt}-${task.ownerId}`}
                        orgId={orgId}
                        task={view(task, section.overdue === true)}
                        canEdit={canWrite}
                        showOwner={showAll}
                        assignees={assignees}
                        businessDays={businessDays}
                        templates={templates}
                        kinds={kinds}
                        whatsapp={whatsapp}
                      />
                    ))}
                  </ul>
                </Card>
              ))
          )}

          {teamTasks.length > 0 ? (
            <Card aria-labelledby="tasks-team">
              <CardHeader id="tasks-team" title={`משימות הצוות שלי (${formatNumber(teamTasks.length)})`} />
              <p className="border-b border-line px-4 py-2.5 text-sm text-ink-soft sm:px-5">
                משימות שניתנו לצוות שלכם ועוד אין להן אחראי. מי שלוחץ ראשון על &quot;לקחתי&quot; הופך לאחראי.
              </p>
              <ul className="divide-y divide-line">
                {teamTasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    orgId={orgId}
                    task={view(task, task.dueAt !== null && zoneDate(new Date(task.dueAt), context.org.timeZone) < today)}
                    canEdit={canWrite}
                    showOwner={false}
                    assignees={[]}
                  />
                ))}
              </ul>
            </Card>
          ) : null}

          {covering.map((group) => (
            <Card key={group.userId} aria-labelledby={`tasks-for-${group.userId}`}>
              <CardHeader id={`tasks-for-${group.userId}`} title={`בשביל ${group.name} (${formatNumber(group.tasks.length)})`} />
              <p className="border-b border-line px-4 py-2.5 text-sm text-ink-soft sm:px-5">
                {group.name} {absenceLabel(group.kind)} עד {shortDay(group.endsOn)}. המשימות נשארות על שמו, ואתם יכולים לסיים, לדחות ולערוך אותן.
                {group.truncated ? " מוצגות 300 המשימות הראשונות." : null}
              </p>
              {group.tasks.length === 0 ? (
                <p className="px-4 py-3 text-sm text-ink-soft sm:px-5">אין משימות פתוחות.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {group.tasks.map((task) => (
                    <TaskRow
                      key={`${task.id}-${task.dueAt}-${task.remindAt}`}
                      orgId={orgId}
                      task={view(task, task.dueAt !== null && zoneDate(new Date(task.dueAt), context.org.timeZone) < today)}
                      canEdit={canWrite}
                      showOwner={false}
                      // a deputy does not hand the task over (HEB-08)
                      assignees={[]}
                      businessDays={businessDays}
                      templates={templates}
                      kinds={kinds}
                      whatsapp={whatsapp}
                    />
                  ))}
                </ul>
              )}
            </Card>
          ))}

          {groups.done.length > 0 ? (
            <Card aria-labelledby="tasks-done">
              <CardHeader id="tasks-done" title="הושלמו לאחרונה" />
              <ul className="divide-y divide-line">
                {groups.done.map((task) => (
                  <TaskRow
                    key={task.id}
                    orgId={orgId}
                    task={view(task, false)}
                    canEdit={canWrite}
                    showOwner={showAll}
                    assignees={assignees}
                    businessDays={businessDays}
                    templates={templates}
                    kinds={kinds}
                    whatsapp={whatsapp}
                  />
                ))}
              </ul>
            </Card>
          ) : null}
        </div>

        {canWrite ? (
          // first on a phone, beside the list on a computer
          <div className="order-first lg:sticky lg:top-20 lg:order-none">
            {/* REC-08: "?new=1" comes from the top bar's "+"; the key opens it afresh when the page is already shown */}
            <NewTaskPanel key={openNew ? "new" : "list"} startOpen={openNew}>
              <Card aria-labelledby="new-task-title">
                <CardHeader id="new-task-title" title="משימה חדשה" />
                <CardBody>
                  <TaskForm orgId={orgId} assignees={assignees} myUserId={user.id} today={today} calendar={calendar ?? undefined} templates={templates} teams={teams.assignable} kinds={kinds} />
                </CardBody>
              </Card>
            </NewTaskPanel>
          </div>
        ) : null}
      </div>
    </>
  );
}

/**
 * The table view (LST-09): every task (open and closed), with search, advanced
 * filter, sorting, the user's columns, saved views, editing in the cell, bulk
 * actions and export, as in the other lists.
 */
async function TasksTableView({ orgId, context, query, showAll }: { orgId: string; context: OrgContext; query: Query; showAll: boolean }) {
  const search = firstParam(query.q).trim();
  const page = parsePage(query.page);
  // FXC-09: the columns and the filter's choices load side by side; prepareListFilter reuses the same reads
  const [listColumns] = await Promise.all([getListColumns(orgId, "task"), startListFilterLookups(orgId, "task")]);
  const filter = await prepareListFilter(orgId, "task", firstParam(query.f), context.user.id, []);
  const filterParam = filter.tree ? JSON.stringify(filter.tree) : null;
  const sortKeys = Object.keys(TASK_SORT_COLUMNS) as Array<keyof typeof TASK_SORT_COLUMNS>;
  const requestedSort = parseSort(firstParam(query.sort), sortKeys, TASK_DEFAULT_SORT);

  const [editing, viewData, { tasks, hasMore, sort, ownerSortBlocked, ownerSortFellBack }] = await Promise.all([
    inlineEditing(orgId, context),
    viewChips(orgId, "task", context),
    listTasks(orgId, { ownerId: showAll ? null : context.user.id, search, page, sort: requestedSort, filter: filter.logic }),
  ]);
  const views = viewData.chips;
  const activeView = views.find((view) => view.id === firstParam(query.sv)) ?? null;
  const shownColumns = activeView?.config.columns ? resolveColumns("task", activeView.config.columns, listColumns.catalog) : listColumns.columns;

  const listHref = (target: number, sortParam: string) => {
    const next = new URLSearchParams();
    next.set("view", "table");
    if (showAll) next.set("who", "all");
    if (search) next.set("q", search);
    if (sortParam !== sortValue(TASK_DEFAULT_SORT)) next.set("sort", sortParam);
    if (filterParam) next.set("f", filterParam);
    if (activeView) next.set("sv", activeView.id);
    if (target > 1) next.set("page", String(target));
    return `${paths.tasks(orgId)}?${next.toString()}`;
  };
  const hrefFor = (target: number) => listHref(target, sortValue(sort));
  const sortHref = (key: string) => listHref(1, sortValue(nextSort(sort, key as (typeof sortKeys)[number], key !== "created")));
  const isFiltered = search !== "" || filter.tree !== null;
  // the time of this request, to mark open tasks that are past due
  const now = new Date().getTime();

  return (
    <>
      <PageHeader title="משימות" actions={<ScreenHelp orgId={orgId} screen="tasks" />} />
      <TasksNav orgId={orgId} showAll={showAll} table withSwitch={false} />
      {/* issue #30: the search, then "סינון מתקדם", "עמודות", "ייצוא" and the view switch in one toolbar row, the top of the
          table's card; the saved views in the same card under it */}
      <OwnerSortNote show={ownerSortFellBack} />
      <ListTools
        active={filter.tree ? 1 : 0}
        search={
          <Form action={paths.tasks(orgId)} role="search" className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="view" value="table" />
            {showAll ? <input type="hidden" name="who" value="all" /> : null}
            <TextField label="חיפוש משימות" hideLabel name="q" type="search" placeholder="חיפוש לפי כותרת" defaultValue={search} className="min-w-0 flex-[1_1_14rem] sm:max-w-md" />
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
            objectType="task"
            listPath={paths.tasks(orgId)}
            views={views}
            activeViewId={activeView?.id ?? null}
            current={{ view: "table", who: showAll ? "all" : undefined, q: search || undefined, f: filterParam ?? undefined }}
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
            ai={(await aiFilterOffered(orgId)) ? { orgId, object: "task" } : undefined}
            listPath={paths.tasks(orgId)}
            keep={Object.fromEntries(Object.entries({ view: "table", who: showAll ? "all" : "", q: search }).filter(([, v]) => v))}
          />
          {activeView?.config.columns ? (
            <p className="py-2 text-sm text-ink-soft">העמודות לפי התצוגה &quot;{activeView.name}&quot;</p>
          ) : (
            <ColumnsPanel orgId={orgId} object="task" catalog={listColumns.catalog} columns={listColumns.columns} saved={listColumns.saved} />
          )}
          {canExport(context.role, await getMyPermissions(orgId)) ? <ExportMenu href={exportHref(paths.tasks(orgId), listHref(1, sortValue(sort)))} /> : null}
          <TasksViewSwitch orgId={orgId} showAll={showAll} table />
        </div>
      </ListTools>
      {tasks.length > 0 ? (
        <div data-list-body="">
          <TasksTable
            orgId={orgId}
            tasks={tasks}
            columns={shownColumns}
            catalog={listColumns.catalog}
            sort={sort}
            ownerSortBlocked={ownerSortBlocked}
            sortHref={sortHref}
            editing={editing}
            now={now}
          />
        </div>
      ) : (
        <div className="rounded-lg border border-line bg-surface">
          {isFiltered || page > 1 ? (
            <EmptyState kind="search"
              title="לא נמצאו משימות"
              description="אין משימות שמתאימות לחיפוש או לסינון. נסו מילה אחרת או נקו את הסינון."
              action={
                <ButtonLink href={`${paths.tasks(orgId)}?view=table${showAll ? "&who=all" : ""}`} variant="secondary">
                  ניקוי הסינון
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState icon={<CheckSquareIcon />} title="אין משימות" description="משימה חדשה מוסיפים בתצוגת הרשימה, או בכרטיס של ליד, איש קשר או עסקה." />
          )}
        </div>
      )}

      <Pagination page={page} hasMore={hasMore} hrefFor={hrefFor} />
    </>
  );
}
