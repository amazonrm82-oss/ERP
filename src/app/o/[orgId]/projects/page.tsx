import type { Metadata } from "next";
import Link from "next/link";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { StageSelect } from "@/features/projects/components/stage-select";
import { boardColumns, boardStages, boardsOf, isProjectOverdue, progressPercent, projectsOnBoard, type Project } from "@/features/projects/model";
import { newProjectPath, projectPath, projectsPath, timePath } from "@/features/projects/paths";
import { getProjectsAccess, listProjectStages, listProjectTemplates, listProjects, projectProgress } from "@/features/projects/queries";
import { listMembers } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { formatDate, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "פרויקטים" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const STAGE_TONES: Record<string, BadgeTone> = { accent: "accent", success: "success", warning: "warning", danger: "danger", neutral: "neutral" };

/**
 * PRJ-03: the projects board (a column per stage) and list, with overdue projects marked. RLS decides what is listed.
 * Owner (933) ב: a board for each template with stages of its own, beside the business-wide board (`?board=<template>`).
 */
export default async function ProjectsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const view = query.view === "list" ? "list" : "board";
  const context = await getOrgContext(orgId);
  const [stages, projects, members, access, templates] = await Promise.all([
    listProjectStages(orgId),
    listProjects(orgId),
    listMembers(orgId),
    getProjectsAccess(orgId),
    listProjectTemplates(orgId),
  ]);
  const boards = boardsOf(stages, templates);
  const board = boards.find((item) => item.key !== null && item.key === query.board)?.key ?? null;
  const boardProjects = projectsOnBoard(stages, projects, board);
  const progress = await projectProgress(orgId, projects.map((project) => project.id));
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const today = zoneDate(new Date(), context.org.timeZone);
  const stageOptions = boardStages(stages, board).map((stage) => ({ id: stage.id, name: stage.name }));
  const stageName = new Map(stages.map((stage) => [stage.id, stage.name]));
  // owner (933) ב: a project that still stands in a stage of another board (its template got stages of its own later) keeps
  // that stage in its select until it moves, as on the project card
  const offBoard = (project: Project) => !stageOptions.some((stage) => stage.id === project.stageId);
  const optionsFor = (project: Project) =>
    offBoard(project) ? [{ id: project.stageId, name: stageName.get(project.stageId) ?? "שלב קודם" }, ...stageOptions] : stageOptions;
  const overdueCount = projects.filter((project) => isProjectOverdue(project, today)).length;
  const percentOf = (project: Project) => {
    const counts = progress.get(project.id);
    return counts ? progressPercent(counts.total, counts.done) : null;
  };

  return (
    <>
      <PageHeader
        title="פרויקטים"
        description={overdueCount > 0 ? `${overdueCount === 1 ? "פרויקט אחד באיחור" : `${overdueCount} פרויקטים באיחור`}.` : "העבודה אחרי עסקה שנסגרה: שלבים, משימות והתקדמות."}
        actions={
          <>
            {access.timeInPlan ? (
              <ButtonLink href={timePath(orgId)} variant="secondary">
                השעות שלי
              </ButtonLink>
            ) : null}
            {context.canWrite ? <ButtonLink href={newProjectPath(orgId)}>פרויקט חדש</ButtonLink> : null}
            <ScreenHelp orgId={orgId} screen="projects" />
          </>
        }
      />
      <Tabs
        label="תצוגה"
        className="mb-4"
        items={[
          { href: projectsPath(orgId, "board", board), label: "לוח", current: view === "board" },
          { href: projectsPath(orgId, "list", board), label: "רשימה", current: view === "list" },
        ]}
      />
      {view === "board" && boards.length > 1 ? (
        <Tabs
          label="לוח של תבנית"
          className="mb-4"
          items={boards.map((item) => ({ href: projectsPath(orgId, "board", item.key), label: item.name, current: item.key === board }))}
        />
      ) : null}
      {projects.length === 0 ? (
        <Card>
          <EmptyState title="עוד אין פרויקטים" description="פותחים פרויקט מעסקה שנסגרה, או מכאן." />
        </Card>
      ) : view === "board" ? (
        <div className="flex gap-3 overflow-x-auto pb-2" role="list" aria-label="לוח פרויקטים">
          {boardColumns(boardStages(stages, board), boardProjects).map(({ stage, projects: column }) => (
            <section key={stage.id} role="listitem" aria-labelledby={`stage-${stage.id}`} className="w-72 shrink-0 space-y-2 rounded-lg border border-line bg-surface-sunken p-2">
              <h2 id={`stage-${stage.id}`} className="flex items-center justify-between gap-2 px-1 text-md font-medium">
                <span className="break-words">{stage.name}</span>
                <Badge tone={STAGE_TONES[stage.color ?? (stage.kind === "done" ? "success" : "neutral")] ?? "neutral"}>{column.length}</Badge>
              </h2>
              {column.map((project) => {
                const overdue = isProjectOverdue(project, today);
                const percent = percentOf(project);
                return (
                  <article key={project.id} className="space-y-2 rounded-md border border-line bg-surface p-3">
                    <Link href={projectPath(orgId, project.id)} className="block break-words font-medium text-ink hover:underline">
                      {project.name}
                    </Link>
                    <div className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
                      {overdue ? <Badge tone="danger">באיחור</Badge> : null}
                      {project.dueDate ? <span>{`יעד: ${formatDate(project.dueDate)}`}</span> : null}
                      {project.ownerId ? <span>{names.get(project.ownerId) ?? ""}</span> : null}
                    </div>
                    {percent !== null ? (
                      <div className="space-y-1">
                        <p className="text-sm text-ink-soft">{`${percent}% הושלם`}</p>
                        <Meter value={percent} max={100} kind="progress" decorative tone={percent === 100 ? "done" : "bar"} />
                      </div>
                    ) : null}
                    {offBoard(project) ? <p className="text-sm text-ink-soft">שלב מלוח אחר</p> : null}
                    <StageSelect
                      orgId={orgId}
                      projectId={project.id}
                      projectName={project.name}
                      stageId={project.stageId}
                      stages={optionsFor(project)}
                      disabled={!canEditRecordHint(context, project.ownerId)}
                    />
                  </article>
                );
              })}
            </section>
          ))}
        </div>
      ) : (
        <Card>
          <Table caption="פרויקטים" hideCaption>
            <thead>
              <tr>
                <Th>שם</Th>
                <Th>שלב</Th>
                <Th>אחראי</Th>
                <Th>תאריך יעד</Th>
                <Th>התקדמות</Th>
              </tr>
            </thead>
            <tbody>
              {projects.map((project) => {
                const percent = percentOf(project);
                return (
                  <Tr key={project.id}>
                    <Td>
                      <Link href={projectPath(orgId, project.id)} className="font-medium text-ink hover:underline">
                        {project.name}
                      </Link>
                    </Td>
                    <Td>{stageName.get(project.stageId) ?? ""}</Td>
                    <Td>{project.ownerId ? (names.get(project.ownerId) ?? "") : "בלי אחראי"}</Td>
                    <Td>
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {project.dueDate ? formatDate(project.dueDate) : "—"}
                        {isProjectOverdue(project, today) ? <Badge tone="danger">באיחור</Badge> : null}
                      </span>
                    </Td>
                    <Td>{percent === null ? "אין משימות" : `${percent}%`}</Td>
                  </Tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
    </>
  );
}
