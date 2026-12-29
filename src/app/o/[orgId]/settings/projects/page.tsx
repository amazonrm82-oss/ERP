import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import {
  deleteMemberHourlyRateAction,
  deleteStageAction,
  deleteTemplateAction,
  initTemplateStagesAction,
  moveStageAction,
  setProjectsModuleAction,
  setTemplateActiveAction,
} from "@/features/projects/actions";
import { HourlyRateForm } from "@/features/projects/components/hourly-rate-form";
import { StageForm } from "@/features/projects/components/stage-form";
import { TemplateForm } from "@/features/projects/components/template-form";
import { STAGES_MAX, TASK_TYPE_LABELS, TEMPLATES_MAX, boardOf, boardStages, type ProjectStage } from "@/features/projects/model";
import { getProjectsAccess, listMemberHourlyRates, listProjectStages, listProjectTemplates, pipelineOptions } from "@/features/projects/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers } from "@/features/settings/queries";
import { formatDate, formatMoney, zoneDate } from "@/lib/format";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "פרויקטים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * PRJ-01 / PRJ-03: the projects module's switch, the board's stages and the templates. Every member reads them; owners and
 * admins of a writable business whose plan holds `projects` change them (switching a template off and removing one need no
 * plan key). RLS and the database's guards decide.
 */
export default async function ProjectSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const [context, access, stages, templates, pipelines] = await Promise.all([
    getOrgContext(orgId),
    getProjectsAccess(orgId),
    listProjectStages(orgId),
    listProjectTemplates(orgId),
    pipelineOptions(orgId),
  ]);
  const admin = isAdminRole(context.role);
  const manageable = admin && context.canWrite;
  // owner (1019) ב: the employees' hourly rates, for owners and admins only (RLS answers nothing to anyone else)
  const [rates, members] = admin && access.inPlan ? await Promise.all([listMemberHourlyRates(orgId), listMembers(orgId)]) : [[], []];
  const memberName = new Map(members.map((member) => [member.userId, member.name]));
  const rateMembers = members.filter((member) => member.status === "active" && member.role !== "viewer").map((member) => ({ userId: member.userId, name: member.name }));
  const today = zoneDate(new Date(), context.org.timeZone);
  const editable = manageable && access.inPlan;
  const generalOptions = boardStages(stages, null).map((stage) => ({ id: stage.id, name: stage.name }));
  const stageName = new Map(stages.map((stage) => [stage.id, stage.name]));
  const pipelineName = new Map(pipelines.map((pipeline) => [pipeline.id, pipeline.name]));

  return (
    <div className="space-y-5">
      <Card aria-labelledby="projects-module">
        <CardHeader id="projects-module" title="מודול הפרויקטים" />
        <CardBody className="space-y-3 text-md">
          <p className="text-ink-soft">פרויקט הוא העבודה אחרי עסקה שנסגרה: שלבים בלוח, משימות לפי תבנית, ציר זמן ואחוז התקדמות. מי שרואה עסקה רואה גם את הפרויקט שלה.</p>
          {!access.inPlan ? (
            <p>פרויקטים לא כלולים בחבילה של העסק.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p>{access.on ? "המודול פעיל." : "המודול כבוי."}</p>
              {manageable ? (
                <ActionButton action={setProjectsModuleAction.bind(null, orgId, !access.on)} pendingText="שומרים…" variant={access.on ? "ghost" : "primary"}>
                  {access.on ? "כיבוי המודול" : "הפעלת המודול"}
                </ActionButton>
              ) : null}
            </div>
          )}
          <p className="text-sm text-ink-soft">{access.timeInPlan ? "רישום שעות כלול בחבילה." : "רישום שעות לא כלול בחבילה."}</p>
        </CardBody>
      </Card>

      <Card aria-labelledby="projects-stages">
        <CardHeader id="projects-stages" title="שלבים בלוח הכללי" />
        <CardBody className="text-sm text-ink-soft">
          <p>הלוח של פרויקטים בלי תבנית, ושל תבניות שאין להן שלבים משלהן. תבנית יכולה לקבל שלבים נפרדים ולוח משלה.</p>
        </CardBody>
        <StageList orgId={orgId} stages={boardStages(stages, null)} templateId={null} manageable={manageable} />
      </Card>

      <Card aria-labelledby="projects-templates">
        <CardHeader id="projects-templates" title="תבניות פרויקט" />
        <ol className="divide-y divide-line border-t border-line">
          {templates.map((template) => (
            <li key={`${template.id}-${template.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="break-words text-md font-medium">{template.name}</p>
                {template.isActive ? null : <Badge>כבויה</Badge>}
                {template.autoOnWon ? <Badge tone="accent">{`נפתח אוטומטית${template.autoPipelineId ? `: ${pipelineName.get(template.autoPipelineId) ?? ""}` : ""}`}</Badge> : null}
              </div>
              <p className="text-sm text-ink-soft">
                {`${template.tasks.length} משימות · שלב התחלה: ${template.stageId && boardStages(stages, template.id).some((stage) => stage.id === template.stageId) ? (stageName.get(template.stageId) ?? "") : "השלב הפתוח הראשון"}${template.dueDays !== null ? ` · יעד אחרי ${template.dueDays} ימים` : ""} · ${boardOf(stages, template.id) ? "לוח משלה" : "הלוח הכללי"}`}
              </p>
              {template.tasks.length > 0 ? (
                <ul className="list-inside list-disc text-sm text-ink-soft">
                  {template.tasks.map((task, index) => (
                    <li key={`${index}-${task.title}`}>{`יום ${task.days}: ${task.title}${task.type === "todo" ? "" : ` (${TASK_TYPE_LABELS[task.type]})`}`}</li>
                  ))}
                </ul>
              ) : null}
              {manageable ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {template.isActive || access.inPlan ? (
                    <ActionButton action={setTemplateActiveAction.bind(null, orgId, template.id, !template.isActive)} pendingText="מעדכנים…" variant="ghost" srLabel={template.name}>
                      {template.isActive ? "כיבוי" : "הפעלה"}
                    </ActionButton>
                  ) : null}
                  <ActionButton action={deleteTemplateAction.bind(null, orgId, template.id)} pendingText="מוחקים…" variant="danger-ghost" srLabel={template.name} confirm="למחוק את התבנית? פרויקטים שנפתחו ממנה יישארו.">
                    מחיקה
                  </ActionButton>
                </div>
              ) : null}
              {editable ? (
                <details className="rounded-md border border-line">
                  <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">עריכת התבנית</summary>
                  <div className="border-t border-line p-3">
                    <TemplateForm
                      orgId={orgId}
                      template={template}
                      stages={boardStages(stages, template.id).map((stage) => ({ id: stage.id, name: stage.name }))}
                      pipelines={pipelines}
                    />
                  </div>
                </details>
              ) : null}
              {/* owner (933) ב: the template's own board */}
              {boardOf(stages, template.id) ? (
                <details className="rounded-md border border-line">
                  <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">{`שלבי התבנית (${boardStages(stages, template.id).length})`}</summary>
                  <div className="border-t border-line">
                    <StageList orgId={orgId} stages={boardStages(stages, template.id)} templateId={template.id} manageable={manageable} />
                  </div>
                </details>
              ) : manageable ? (
                <ActionButton action={initTemplateStagesAction.bind(null, orgId, template.id)} pendingText="יוצרים…" variant="ghost" srLabel={template.name}>
                  שלבים נפרדים לתבנית
                </ActionButton>
              ) : null}
            </li>
          ))}
        </ol>
        {editable && templates.length < TEMPLATES_MAX ? (
          <CardBody className="space-y-2 border-t border-line">
            <h3 className="text-md font-medium">תבנית חדשה</h3>
            <TemplateForm orgId={orgId} stages={generalOptions} pipelines={pipelines} />
          </CardBody>
        ) : null}
      </Card>

      {admin && access.inPlan ? (
        <Card aria-labelledby="projects-hourly-rates">
          <CardHeader id="projects-hourly-rates" title="תעריף שעתי לעובד" />
          <CardBody className="space-y-3 text-sm">
            <p className="text-ink-soft">
              שעות שעובד רשם מחויבות בהזמנה לפי התעריף שלו שהיה בתוקף ביום הרישום. לעובד בלי תעריף, לפי המחיר לשעה של הפרויקט. רק בעלים ומנהלי מערכת רואים את התעריפים; בהזמנה מופיע המחיר של כל שורה.
            </p>
            {rates.length === 0 ? <p className="text-ink-soft">עוד לא נקבעו תעריפים.</p> : null}
          </CardBody>
          {rates.length > 0 ? (
            <ul className="divide-y divide-line border-t border-line">
              {rates.map((rate) => {
                const name = memberName.get(rate.userId) ?? "משתמש";
                return (
                  <li key={rate.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-md sm:px-5">
                    <span>
                      <bdi className="font-medium">{name}</bdi>
                      <span className="text-ink-soft">{` · ${formatMoney(rate.rateAgorot)} לשעה · מ-${formatDate(rate.effectiveFrom)}`}</span>
                    </span>
                    {manageable ? (
                      <ActionButton action={deleteMemberHourlyRateAction.bind(null, orgId, rate.id)} pendingText="מסירים…" variant="danger-ghost" srLabel={name} confirm="להסיר את התעריף? שעות מהימים האלה יחויבו לפי התעריף הקודם של העובד, ובלעדיו לפי המחיר של הפרויקט.">
                        הסרה
                      </ActionButton>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {manageable ? (
            <CardBody className="space-y-2 border-t border-line">
              <h3 className="text-md font-medium">תעריף חדש</h3>
              <HourlyRateForm orgId={orgId} today={today} members={rateMembers} />
            </CardBody>
          ) : null}
        </Card>
      ) : null}

      {!manageable ? (
        <Card>
          <CardBody>
            <p className="text-sm text-ink-soft">{isAdminRole(context.role) ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "רק בעלים ומנהלי מערכת יכולים לשנות את הגדרות הפרויקטים."}</p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

/** The stages of one board (the business-wide one, or a template's own; owner (933) ב), with their controls. */
function StageList({ orgId, stages, templateId, manageable }: { orgId: string; stages: ProjectStage[]; templateId: string | null; manageable: boolean }) {
  return (
    <>
        <ol className="divide-y divide-line border-t border-line">
          {stages.map((stage, index) => (
            <li key={stage.id} className="space-y-2 px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="break-words text-md font-medium">{stage.name}</p>
                {stage.kind === "done" ? <Badge tone="success">הושלם</Badge> : null}
              </div>
              {manageable ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {index > 0 ? (
                    <ActionButton action={moveStageAction.bind(null, orgId, stage.id, "up")} pendingText="מזיזים…" variant="ghost" srLabel={stage.name}>
                      למעלה
                    </ActionButton>
                  ) : null}
                  {index < stages.length - 1 ? (
                    <ActionButton action={moveStageAction.bind(null, orgId, stage.id, "down")} pendingText="מזיזים…" variant="ghost" srLabel={stage.name}>
                      למטה
                    </ActionButton>
                  ) : null}
                  <ActionButton action={deleteStageAction.bind(null, orgId, stage.id)} pendingText="מוחקים…" variant="danger-ghost" srLabel={stage.name} confirm="למחוק את השלב? אי אפשר למחוק שלב שיש בו פרויקטים.">
                    מחיקה
                  </ActionButton>
                </div>
              ) : null}
              {manageable ? (
                <details className="rounded-md border border-line">
                  <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">עריכת השלב</summary>
                  <div className="border-t border-line p-3">
                    <StageForm orgId={orgId} stage={stage} />
                  </div>
                </details>
              ) : null}
            </li>
          ))}
        </ol>
        {manageable && stages.length < STAGES_MAX ? (
          <CardBody className="border-t border-line">
            <StageForm orgId={orgId} templateId={templateId} />
          </CardBody>
        ) : null}
    </>
  );
}
