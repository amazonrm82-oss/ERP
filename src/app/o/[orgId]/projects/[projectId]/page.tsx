import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";
import { AddTaskForm } from "@/features/projects/components/add-task-form";
import { BillHoursForm } from "@/features/projects/components/bill-hours-form";
import { ProjectStatusCard } from "@/features/project-status/components/project-status-card";
import { ProjectBudgetForm } from "@/features/projects/components/project-budget-form";
import { ProjectProfitCard } from "@/features/expenses/components/project-profit-card";
import { actualAgorot, budgetUsedPercent, minutesToHours } from "@/features/projects/budget";
import { getOrdersAccess } from "@/features/orders/access";
import { orderPath } from "@/features/orders/paths";
import { ProjectFileUploader } from "@/features/projects/components/project-file-uploader";
import { ProjectDetailsForm } from "@/features/projects/components/project-details-form";
import { StageSelect } from "@/features/projects/components/stage-select";
import { Stopwatch } from "@/features/projects/components/stopwatch";
import { TimeEntryForm } from "@/features/projects/components/time-entry-form";
import { deleteProjectAction } from "@/features/projects/actions";
import { deleteTimeEntryAction } from "@/features/projects/time-actions";
import { deleteProjectFileAction } from "@/features/projects/file-actions";
import { boardStages, formatMinutes, isProjectOverdue, progressPercent, projectEventText } from "@/features/projects/model";
import { projectsPath } from "@/features/projects/paths";
import {
  billedLineOrders,
  getProject,
  getProjectBudget,
  getProjectsAccess,
  linkedNames,
  listProjectEvents,
  listProjectFiles,
  listProjectStages,
  listProjectDraftOrders,
  listProjectTasks,
  listTimeEntries,
  projectProgress,
  runningEntry,
} from "@/features/projects/queries";
import { ALLOWED_TYPES, formatBytes, opensInBrowser } from "@/features/files/types";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { formatDate, formatDateTime, formatMoney, formatNumber, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "פרויקט" };

type Props = { params: Promise<{ orgId: string; projectId: string }> };

const TASK_STATUS_LABELS: Record<string, string> = { open: "פתוחה", done: "בוצעה", cancelled: "בוטלה" };

/**
 * PRJ-02: the project card: customer, deal, stage, due date, owner, team, tasks, timeline and progress; its own files and a
 * link to the deal's files (owner (936) ב). The stage picker offers the project's board (its template's own stages, 933 ב).
 * PRJ-04: its hours and the stopwatch, while the plan holds `time_tracking`.
 */
export default async function ProjectPage({ params }: Props) {
  const { orgId, projectId } = await params;
  if (!isUuid(projectId)) notFound();
  const context = await getOrgContext(orgId);
  const project = await getProject(orgId, projectId);
  if (!project) notFound();
  const [stages, tasks, events, members, links, progress, access, files] = await Promise.all([
    listProjectStages(orgId),
    listProjectTasks(orgId, projectId),
    listProjectEvents(orgId, projectId),
    listMembers(orgId),
    linkedNames(orgId, project),
    projectProgress(orgId, [projectId]),
    getProjectsAccess(orgId),
    listProjectFiles(orgId, projectId),
  ]);
  // PRJ-06: budget vs actual (a failed read hides the card)
  const budget = access.inPlan ? await getProjectBudget(orgId, projectId) : null;
  const [entries, running] = access.timeInPlan
    ? await Promise.all([listTimeEntries(orgId, { projectId }), runningEntry(orgId, context.user.id)])
    : [[], null];
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const today = zoneDate(new Date(), context.org.timeZone);
  const counts = progress.get(projectId);
  const percent = counts ? progressPercent(counts.total, counts.done) : null;
  const stage = stages.find((item) => item.id === project.stageId);
  const boardOptions = boardStages(stages, project.templateId).map((s) => ({ id: s.id, name: s.name }));
  // a project that still stands in a stage of another board keeps it shown until it moves (933 ב)
  if (stage && !boardOptions.some((s) => s.id === stage.id)) boardOptions.unshift({ id: stage.id, name: stage.name });
  const editable = canEditRecordHint(context, project.ownerId);
  const active = members.filter((member) => member.status === "active" && member.role !== "viewer").map((member) => ({ userId: member.userId, name: member.name }));
  const finished = entries.filter((entry) => entry.minutes !== null);
  const totalMinutes = finished.reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  const billableMinutes = finished.filter((entry) => entry.billable).reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  // PRJ-05: billable hours not billed yet go into a draft order of the project's customer
  const unbilledMinutes = finished.filter((entry) => entry.billable && !entry.billedOrderLineId).reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  const ordersAccess = await getOrdersAccess(orgId);
  const hasCustomer = Boolean(project.dealId || project.contactId || project.companyId);
  const canBill = access.inPlan && access.timeInPlan && ordersAccess.on && context.canWrite && context.role !== "viewer" && hasCustomer;
  const [drafts, billedOrders] = await Promise.all([
    canBill && unbilledMinutes > 0 ? listProjectDraftOrders(orgId, project) : Promise.resolve([]),
    billedLineOrders(
      orgId,
      finished.flatMap((entry) => (entry.billedOrderLineId ? [entry.billedOrderLineId] : [])),
    ),
  ]);

  return (
    <>
      <PageHeader
        title={project.name}
        back={{ href: projectsPath(orgId), label: "פרויקטים" }}
        actions={isProjectOverdue(project, today) ? <Badge tone="danger">באיחור</Badge> : project.completedAt ? <Badge tone="success">הושלם</Badge> : null}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          <Card aria-labelledby="project-summary">
            <CardHeader id="project-summary" title="פרטים" />
            <CardBody className="space-y-4">
              <dl className="grid gap-3 text-md sm:grid-cols-2">
                <div>
                  <dt className="text-sm text-ink-soft">שלב</dt>
                  <dd>
                    <StageSelect orgId={orgId} projectId={project.id} projectName={project.name} stageId={project.stageId} stages={boardOptions} disabled={!editable} />
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">התקדמות</dt>
                  <dd className="space-y-1">
                    <p>{percent === null ? "אין משימות" : `${percent}% (${counts?.done ?? 0} מתוך ${counts?.total ?? 0} משימות)`}</p>
                    {percent !== null ? <Meter value={percent} max={100} kind="progress" decorative tone={percent === 100 ? "done" : "bar"} /> : null}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">לקוח</dt>
                  <dd className="break-words">
                    {project.contactId && links.contact ? (
                      <Link href={paths.contact(orgId, project.contactId)} className="text-accent-strong hover:underline">
                        {links.contact}
                      </Link>
                    ) : project.companyId && links.company ? (
                      <Link href={paths.company(orgId, project.companyId)} className="text-accent-strong hover:underline">
                        {links.company}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">עסקה</dt>
                  <dd className="break-words">
                    {project.dealId && links.deal ? (
                      <Link href={paths.deal(orgId, project.dealId)} className="text-accent-strong hover:underline">
                        {links.deal}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">אחראי</dt>
                  <dd>{project.ownerId ? (names.get(project.ownerId) ?? "משתמש שאינו פעיל") : "בלי אחראי"}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">תאריכים</dt>
                  <dd>{`התחלה ${formatDate(project.startDate)}${project.dueDate ? ` · יעד ${formatDate(project.dueDate)}` : ""}`}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">שלב נוכחי</dt>
                  <dd>{stage ? `${stage.name}${stage.kind === "done" ? " (הושלם)" : ""}` : "—"}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">קבצי העסקה</dt>
                  <dd>
                    {project.dealId && links.deal ? (
                      <Link href={paths.deal(orgId, project.dealId)} className="text-accent-strong hover:underline">
                        בכרטיס העסקה
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
              </dl>
              {project.description ? <p className="whitespace-pre-line break-words text-md">{project.description}</p> : null}
            </CardBody>
          </Card>

          <Card aria-labelledby="project-files">
            <CardHeader id="project-files" title={files.length ? `קבצים (${files.length})` : "קבצים"} />
            <CardBody className="space-y-4">
              {files.length === 0 ? (
                <p className="text-ink-soft">אין קבצים בפרויקט.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {files.map((file) => {
                    const viewable = opensInBrowser(file.mimeType);
                    return (
                      <li key={file.id} className="flex flex-wrap items-center gap-3 py-2">
                        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-md bg-canvas text-xs font-semibold text-ink-soft">
                          {ALLOWED_TYPES[file.mimeType] ?? "קובץ"}
                        </span>
                        <span className="min-w-0 flex-1">
                          <a
                            href={`${paths.file(orgId, file.id)}${viewable ? "?view=1" : ""}`}
                            target={viewable ? "_blank" : undefined}
                            rel="noopener"
                            className="block truncate font-medium text-accent-strong underline-offset-4 hover:underline"
                          >
                            {file.name}
                            {viewable ? <span className="sr-only"> (נפתח בחלון חדש)</span> : null}
                          </a>
                          <span className="block text-sm text-ink-soft">
                            {`${formatBytes(file.sizeBytes)} · ${formatDateTime(file.createdAt)}${file.uploadedBy ? ` · ${names.get(file.uploadedBy) ?? ""}` : ""}`}
                          </span>
                        </span>
                        {context.canWrite && (file.uploadedBy === context.user.id || isAdminRole(context.role)) ? (
                          <ActionButton
                            action={deleteProjectFileAction.bind(null, orgId, project.id, file.id)}
                            pendingText="מוחקים…"
                            variant="danger-ghost"
                            srLabel={file.name}
                            confirm="למחוק את הקובץ? אי אפשר לשחזר."
                          >
                            מחיקה
                          </ActionButton>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
              {context.canWrite && access.inPlan ? <ProjectFileUploader orgId={orgId} projectId={project.id} /> : null}
              {project.dealId && links.deal ? (
                <p className="text-sm text-ink-soft">
                  {"קבצים שצורפו לעסקה נמצאים "}
                  <Link href={paths.deal(orgId, project.dealId)} className="text-accent-strong hover:underline">
                    בכרטיס העסקה
                  </Link>
                  .
                </p>
              ) : null}
            </CardBody>
          </Card>

          <Card aria-labelledby="project-tasks">
            <CardHeader id="project-tasks" title="משימות" />
            <CardBody className="space-y-4">
              {tasks.length === 0 ? (
                <p className="text-ink-soft">אין משימות שאתם רואים בפרויקט.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {tasks.map((task) => (
                    <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className={task.status === "done" ? "break-words text-ink-soft line-through" : "break-words text-ink"}>{task.title}</span>
                      <span className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                        {task.dueAt ? <span>{formatDate(task.dueAt)}</span> : null}
                        {task.ownerId ? <span>{names.get(task.ownerId) ?? ""}</span> : null}
                        <Badge tone={task.status === "done" ? "success" : "neutral"}>{TASK_STATUS_LABELS[task.status] ?? task.status}</Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-sm text-ink-soft">
                <Link href={paths.tasks(orgId)} className="text-accent-strong hover:underline">
                  לרשימת המשימות
                </Link>{" "}
                (שם מסמנים משימה כבוצעה).
              </p>
              {context.canWrite ? <AddTaskForm orgId={orgId} projectId={project.id} members={active} currentUserId={context.user.id} /> : null}
            </CardBody>
          </Card>

          {budget ? (
            <Card aria-labelledby="project-budget">
              <CardHeader id="project-budget" title="תקציב מול ביצוע" />
              <CardBody className="space-y-4">
                <dl className="grid gap-3 text-md sm:grid-cols-2">
                  <div>
                    <dt className="text-sm text-ink-soft">שעות</dt>
                    <dd className="space-y-1">
                      <p>
                        {budget.budgetHours !== null
                          ? `${formatNumber(minutesToHours(budget.minutes))} מתוך ${formatNumber(budget.budgetHours)} שעות${budgetUsedPercent(minutesToHours(budget.minutes), budget.budgetHours) !== null ? ` (${budgetUsedPercent(minutesToHours(budget.minutes), budget.budgetHours)}%)` : ""}`
                          : `${formatNumber(minutesToHours(budget.minutes))} שעות (אין תקציב שעות)`}
                      </p>
                      {budget.budgetHours !== null ? (
                        <Meter
                          value={Math.min(100, budgetUsedPercent(minutesToHours(budget.minutes), budget.budgetHours) ?? 0)}
                          max={100}
                          kind="progress"
                          decorative
                          tone={(budgetUsedPercent(minutesToHours(budget.minutes), budget.budgetHours) ?? 0) > 100 ? "alert" : "bar"}
                        />
                      ) : null}
                      {budget.hoursPartial ? <p className="text-sm text-ink-soft">רק השעות שאתם רואים.</p> : null}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">שווי השעות</dt>
                    <dd>
                      {budget.hoursWorthAgorot !== null
                        ? formatMoney(budget.hoursWorthAgorot)
                        : budget.hourlyRateAgorot === null
                          ? "אין מחיר לשעה"
                          : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">{'הוצאות (לפני מע"מ)'}</dt>
                    <dd>{budget.costsShown ? `${formatMoney(budget.expensesAgorot ?? 0)}${budget.expenseCount ? ` (${budget.expenseCount})` : ""}` : "מוצג למי שרואה עלויות"}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">{'בפועל מול תקציב (לפני מע"מ)'}</dt>
                    <dd>
                      {actualAgorot(budget) === null
                        ? "—"
                        : budget.budgetAgorot !== null
                          ? `${formatMoney(actualAgorot(budget))} מתוך ${formatMoney(budget.budgetAgorot)} (${budgetUsedPercent(actualAgorot(budget) ?? 0, budget.budgetAgorot)}%)`
                          : formatMoney(actualAgorot(budget))}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">{'נמכר (העסקה, לפני מע"מ)'}</dt>
                    <dd>{budget.soldAgorot !== null ? formatMoney(budget.soldAgorot) : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-ink-soft">נשאר מהמכירה</dt>
                    <dd>{budget.soldAgorot !== null && actualAgorot(budget) !== null ? formatMoney(budget.soldAgorot - (actualAgorot(budget) ?? 0)) : "—"}</dd>
                  </div>
                </dl>
                {editable ? (
                  <ProjectBudgetForm
                    orgId={orgId}
                    projectId={project.id}
                    budgetHours={budget.budgetHours !== null ? String(budget.budgetHours) : ""}
                    budgetAmount={budget.budgetAgorot !== null ? String(budget.budgetAgorot / 100) : ""}
                    hourlyRate={budget.hourlyRateAgorot !== null ? String(budget.hourlyRateAgorot / 100) : ""}
                  />
                ) : null}
              </CardBody>
            </Card>
          ) : null}

          {/* EXP-02: revenue less product costs less direct expenses (cost rights and the expenses module only) */}
          {access.inPlan ? (
            <Suspense fallback={null}>
              <ProjectProfitCard orgId={orgId} projectId={project.id} />
            </Suspense>
          ) : null}

          {access.timeInPlan ? (
            <Card aria-labelledby="project-time">
              <CardHeader id="project-time" title="שעות" />
              <CardBody className="space-y-4">
                <p className="text-md">{`סה"כ ${formatMinutes(totalMinutes)}, מתוכן לחיוב ${formatMinutes(billableMinutes)} (מה שאתם רואים).`}</p>
                {context.canWrite && context.role !== "viewer" ? (
                  <Stopwatch
                    orgId={orgId}
                    running={running ? { id: running.id, runningSince: running.runningSince ?? "", projectId: running.projectId, label: running.projectId === project.id ? "" : "(בפרויקט אחר)" } : null}
                    startOn={{ projectId: project.id, taskId: null, label: "" }}
                  />
                ) : null}
                {finished.length > 0 ? (
                  <ul className="divide-y divide-line">
                    {finished.map((entry) => (
                      <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-md">
                        <span className="min-w-0 break-words">
                          {`${formatDate(entry.entryDate)} · ${formatMinutes(entry.minutes ?? 0)}${entry.userId ? ` · ${names.get(entry.userId) ?? ""}` : ""}`}
                          {entry.description ? <span className="block text-sm text-ink-soft">{entry.description}</span> : null}
                        </span>
                        <span className="flex items-center gap-2">
                          {entry.billedOrderLineId ? (
                            billedOrders.get(entry.billedOrderLineId) ? (
                              <Link href={orderPath(orgId, billedOrders.get(entry.billedOrderLineId) ?? "")} className="text-sm text-accent-strong hover:underline">
                                חויב בהזמנה
                              </Link>
                            ) : (
                              <Badge tone="success">חויב</Badge>
                            )
                          ) : entry.billable ? (
                            <Badge tone="accent">לחיוב</Badge>
                          ) : null}
                          {context.canWrite && !entry.billedOrderLineId ? (
                            <ActionButton action={deleteTimeEntryAction.bind(null, orgId, entry.id)} pendingText="מוחקים…" variant="danger-ghost" confirm="למחוק את רישום השעות?">
                              מחיקה
                            </ActionButton>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {canBill && unbilledMinutes > 0 ? (
                  <BillHoursForm
                    orgId={orgId}
                    projectId={project.id}
                    minutesLabel={formatMinutes(unbilledMinutes)}
                    defaultPrice={budget?.hourlyRateAgorot ? String(budget.hourlyRateAgorot / 100) : ""}
                    drafts={drafts.map((draft) => ({ id: draft.id, label: `טיוטה מ-${formatDate(draft.createdAt)}` }))}
                  />
                ) : null}
                {context.canWrite && context.role !== "viewer" ? <TimeEntryForm orgId={orgId} today={today} projectId={project.id} /> : null}
              </CardBody>
            </Card>
          ) : null}

          {editable && access.inPlan ? <ProjectStatusCard orgId={orgId} projectId={project.id} projectName={project.name} businessName={context.org.name} /> : null}

          {editable ? (
            <Card aria-labelledby="project-edit">
              <CardHeader id="project-edit" title="עריכה" />
              <CardBody className="space-y-4">
                <ProjectDetailsForm orgId={orgId} project={project} members={active} />
                {context.canDelete ? (
                  <ActionButton
                    action={deleteProjectAction.bind(null, orgId, project.id)}
                    pendingText="מוחקים…"
                    variant="danger-ghost"
                    confirm="למחוק את הפרויקט? המשימות שלו יישארו, בלי הפרויקט, והקבצים שלו יימחקו. פרויקט שנרשמו עליו שעות לא נמחק: סמנו אותו כהושלם."
                  >
                    מחיקת הפרויקט
                  </ActionButton>
                ) : null}
              </CardBody>
            </Card>
          ) : null}
        </div>

        <Card aria-labelledby="project-timeline">
          <CardHeader id="project-timeline" title="ציר זמן" />
          <CardBody>
            {events.length === 0 ? (
              <p className="text-ink-soft">עוד אין עדכונים.</p>
            ) : (
              <ol className="space-y-3">
                {events.map((event) => (
                  <li key={event.id} className="text-md">
                    <p className="break-words">{projectEventText(event.kind, event.detail, (id) => names.get(id) ?? null, event.taskTitle)}</p>
                    <p className="text-sm text-ink-soft">
                      {formatDateTime(event.createdAt)}
                      {event.actorId ? ` · ${names.get(event.actorId) ?? ""}` : " · המערכת"}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
