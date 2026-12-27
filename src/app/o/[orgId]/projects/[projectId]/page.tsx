import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";
import { AddTaskForm } from "@/features/projects/components/add-task-form";
import { ProjectDetailsForm } from "@/features/projects/components/project-details-form";
import { StageSelect } from "@/features/projects/components/stage-select";
import { Stopwatch } from "@/features/projects/components/stopwatch";
import { TimeEntryForm } from "@/features/projects/components/time-entry-form";
import { deleteProjectAction } from "@/features/projects/actions";
import { deleteTimeEntryAction } from "@/features/projects/time-actions";
import { formatMinutes, isProjectOverdue, progressPercent, projectEventText } from "@/features/projects/model";
import { projectsPath } from "@/features/projects/paths";
import {
  getProject,
  getProjectsAccess,
  linkedNames,
  listProjectEvents,
  listProjectStages,
  listProjectTasks,
  listTimeEntries,
  projectProgress,
  runningEntry,
} from "@/features/projects/queries";
import { listMembers } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { formatDate, formatDateTime, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "פרויקט" };

type Props = { params: Promise<{ orgId: string; projectId: string }> };

const TASK_STATUS_LABELS: Record<string, string> = { open: "פתוחה", done: "בוצעה", cancelled: "בוטלה" };

/**
 * PRJ-02: the project card: customer, deal, stage, due date, owner, team, tasks, files (the deal's), timeline and progress.
 * PRJ-04: its hours and the stopwatch, while the plan holds `time_tracking`.
 */
export default async function ProjectPage({ params }: Props) {
  const { orgId, projectId } = await params;
  if (!isUuid(projectId)) notFound();
  const context = await getOrgContext(orgId);
  const project = await getProject(orgId, projectId);
  if (!project) notFound();
  const [stages, tasks, events, members, links, progress, access] = await Promise.all([
    listProjectStages(orgId),
    listProjectTasks(orgId, projectId),
    listProjectEvents(orgId, projectId),
    listMembers(orgId),
    linkedNames(orgId, project),
    projectProgress(orgId, [projectId]),
    getProjectsAccess(orgId),
  ]);
  const [entries, running] = access.timeInPlan
    ? await Promise.all([listTimeEntries(orgId, { projectId }), runningEntry(orgId, context.user.id)])
    : [[], null];
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const today = zoneDate(new Date(), context.org.timeZone);
  const counts = progress.get(projectId);
  const percent = counts ? progressPercent(counts.total, counts.done) : null;
  const stage = stages.find((item) => item.id === project.stageId);
  const editable = canEditRecordHint(context, project.ownerId);
  const active = members.filter((member) => member.status === "active" && member.role !== "viewer").map((member) => ({ userId: member.userId, name: member.name }));
  const finished = entries.filter((entry) => entry.minutes !== null);
  const totalMinutes = finished.reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  const billableMinutes = finished.filter((entry) => entry.billable).reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);

  return (
    <>
      <PageHeader
        title={project.name}
        back={{ href: projectsPath(orgId), label: "פרויקטים" }}
        actions={isProjectOverdue(project, today) ? <Badge tone="danger">באיחור</Badge> : project.completedAt ? <Badge tone="success">הושלם</Badge> : null}
      />
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <div className="space-y-4">
          <Card aria-labelledby="project-summary">
            <CardHeader id="project-summary" title="פרטים" />
            <CardBody className="space-y-4">
              <dl className="grid gap-3 text-md sm:grid-cols-2">
                <div>
                  <dt className="text-sm text-ink-soft">שלב</dt>
                  <dd>
                    <StageSelect orgId={orgId} projectId={project.id} projectName={project.name} stageId={project.stageId} stages={stages.map((s) => ({ id: s.id, name: s.name }))} disabled={!editable} />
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
                  <dt className="text-sm text-ink-soft">קבצים</dt>
                  <dd>
                    {project.dealId && links.deal ? (
                      <Link href={paths.deal(orgId, project.dealId)} className="text-accent-strong hover:underline">
                        בכרטיס העסקה
                      </Link>
                    ) : (
                      "מצרפים קבצים בכרטיס העסקה"
                    )}
                  </dd>
                </div>
              </dl>
              {project.description ? <p className="whitespace-pre-line break-words text-md">{project.description}</p> : null}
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
                          {entry.billable ? <Badge tone="accent">לחיוב</Badge> : null}
                          {context.canWrite ? (
                            <ActionButton action={deleteTimeEntryAction.bind(null, orgId, entry.id)} pendingText="מוחקים…" variant="danger-ghost" confirm="למחוק את רישום השעות?">
                              מחיקה
                            </ActionButton>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {context.canWrite && context.role !== "viewer" ? <TimeEntryForm orgId={orgId} today={today} projectId={project.id} /> : null}
              </CardBody>
            </Card>
          ) : null}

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
                    confirm="למחוק את הפרויקט? המשימות שלו יישארו, בלי הפרויקט. פרויקט שנרשמו עליו שעות לא נמחק: סמנו אותו כהושלם."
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
