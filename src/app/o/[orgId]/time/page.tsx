import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { Stopwatch } from "@/features/projects/components/stopwatch";
import { TimeEntryForm } from "@/features/projects/components/time-entry-form";
import { formatMinutes } from "@/features/projects/model";
import { getProjectsAccess, listTimeEntries, projectOptions, runningEntry } from "@/features/projects/queries";
import { deleteTimeEntryAction, setBillableAction } from "@/features/projects/time-actions";
import { getOrgContext } from "@/features/shell/queries";
import { addDays } from "@/lib/calendar-grid";
import { formatDate, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "השעות שלי" };

type Props = { params: Promise<{ orgId: string }> };

/** PRJ-04: the person's own hours of the last 30 days, the stopwatch, and an entry typed by hand. */
export default async function TimePage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const access = await getProjectsAccess(orgId);
  if (!access.timeInPlan) {
    return (
      <>
        <PageHeader title="השעות שלי" />
        <Card>
          <CardBody>
            <p>רישום שעות לא כלול בחבילה של העסק.</p>
          </CardBody>
        </Card>
      </>
    );
  }
  const today = zoneDate(new Date(), context.org.timeZone);
  const from = addDays(today, -30);
  const [entries, running, projects] = await Promise.all([
    listTimeEntries(orgId, { userId: context.user.id, from }),
    runningEntry(orgId, context.user.id),
    projectOptions(orgId),
  ]);
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  const finished = entries.filter((entry) => entry.minutes !== null);
  const total = finished.reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  const billable = finished.filter((entry) => entry.billable).reduce((sum, entry) => sum + (entry.minutes ?? 0), 0);
  const canLog = context.canWrite && context.role !== "viewer";

  return (
    <>
      <PageHeader title="השעות שלי" description={`30 הימים האחרונים: ${formatMinutes(total)}, מתוכן לחיוב ${formatMinutes(billable)}.`} />
      <div className="space-y-4">
        {running ? (
          <Card aria-labelledby="time-running">
            <CardHeader id="time-running" title="שעון עצר" />
            <CardBody>
              <Stopwatch
                orgId={orgId}
                running={{ id: running.id, runningSince: running.runningSince ?? "", projectId: running.projectId, label: running.projectId ? (projectName.get(running.projectId) ?? "") : "" }}
              />
            </CardBody>
          </Card>
        ) : null}
        {canLog ? (
          <Card aria-labelledby="time-new">
            <CardHeader id="time-new" title="רישום שעות" />
            <CardBody className="space-y-3">
              {projects.length === 0 ? (
                <p className="text-ink-soft">אין פרויקטים לרשום עליהם שעות.</p>
              ) : (
                <TimeEntryForm orgId={orgId} today={today} projects={projects} />
              )}
              <p className="text-sm text-ink-soft">שעון עצר מפעילים מכרטיס הפרויקט.</p>
            </CardBody>
          </Card>
        ) : null}
        <Card aria-labelledby="time-list">
          <CardHeader id="time-list" title="הרישומים שלי" />
          {finished.length === 0 ? (
            <EmptyState compact title="עוד אין שעות ב-30 הימים האחרונים" />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {finished.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-md sm:px-5">
                  <span className="min-w-0 break-words">
                    {`${formatDate(entry.entryDate)} · ${formatMinutes(entry.minutes ?? 0)}${entry.projectId ? ` · ${projectName.get(entry.projectId) ?? ""}` : ""}`}
                    {entry.description ? <span className="block text-sm text-ink-soft">{entry.description}</span> : null}
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    {entry.billable ? <Badge tone="accent">לחיוב</Badge> : null}
                    {canLog ? (
                      <>
                        <ActionButton action={setBillableAction.bind(null, orgId, entry.id, !entry.billable)} pendingText="מעדכנים…" variant="ghost">
                          {entry.billable ? "לא לחיוב" : "לחיוב"}
                        </ActionButton>
                        <ActionButton action={deleteTimeEntryAction.bind(null, orgId, entry.id)} pendingText="מוחקים…" variant="danger-ghost" confirm="למחוק את רישום השעות?">
                          מחיקה
                        </ActionButton>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
