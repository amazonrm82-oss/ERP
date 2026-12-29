import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { buttonClasses } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { BackIcon } from "@/components/ui/icons";
import { deleteAutomationAction, restoreAutomationVersionAction, setAutomationActiveAction } from "@/features/automations/actions";
import { FlowView } from "@/features/automations/components/flow-view";
import { DormantActivationDialog } from "@/features/automations/components/dormant-activation-dialog";
import { TestRunForm } from "@/features/automations/components/test-run-form";
import { DORMANT_ASK_PARAM, DORMANT_TRIGGER, DORMANT_WAIT_LINE, shouldAskDormant } from "@/features/automations/dormant-activation";
import { ACTION_LABELS, type ActionType } from "@/features/automations/definitions";
import { actionsMissingReason } from "@/features/automations/convert";
import { describeRule, quotaSkipLabel, retryLine, STEP_ERRORS, stepWarningTexts } from "@/features/automations/describe";
import { getAutomation, getDormantCount, getLookups, listRuns, listTestRecords, listVersions } from "@/features/automations/queries";
import { KEPT_VERSIONS, versionSaver } from "@/features/automations/versions";
import { FLOW_LOG_LABELS, flowLogText } from "@/features/automations/flow";
import { aiStepLogText, WAITING_FOR_AI_LABEL, waitingForAi } from "@/features/automations/ai-step";
import { canManageAutomations } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { ruleAuthorshipLine } from "@/features/automations/authorship";
import { getOrgContext, getUserNames } from "@/features/shell/queries";
import { formatDate, formatDateTime, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "אוטומציה" };

type Props = {
  params: Promise<{ orgId: string; automationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const RUN_STATUS = {
  success: { label: "הצליחה", tone: "success" },
  partial: { label: "חלקית", tone: "warning" },
  failed: { label: "נכשלה", tone: "danger" },
  skipped: { label: "דולגה", tone: "neutral" },
  // AUT-10: a run at a wait, and one a wait ended without continuing (the rule was switched off, the record left ...)
  waiting: { label: "ממתינה", tone: "accent" },
  stopped: { label: "נעצרה", tone: "neutral" },
} as const;

const RECORD_PATH = { lead: paths.lead, contact: paths.contact, company: paths.company, deal: paths.deal } as const;

export default async function AutomationPage({ params, searchParams }: Props) {
  const { orgId, automationId } = await params;
  const query = await searchParams;
  const { role, canWrite, org } = await getOrgContext(orgId);
  // PRM-01: a member with the automations permission manages them too
  if (!canManageAutomations(role, await getMyPermissions(orgId)) || !isUuid(automationId)) {
    notFound();
  }
  const automation = await getAutomation(orgId, automationId);
  if (!automation) {
    notFound();
  }
  const [lookups, runs, records, versions] = await Promise.all([
    getLookups(orgId),
    listRuns(orgId, automationId),
    listTestRecords(orgId, automation.entity),
    // AUT-11: the newest 20 versions
    listVersions(orgId, automationId),
  ]);
  // PRM-01: who made the rule and who changed it last; AUT-11: who saved each version
  const people = await getUserNames([automation.createdBy, automation.updatedBy, ...versions.map((v) => v.savedBy)]);
  const description = describeRule(automation, lookups);
  // RET-01 (64) ג: right after a dormant rule is switched on, ask about the customers already dormant
  const today = zoneDate(new Date(), org.timeZone);
  const asked = query[DORMANT_ASK_PARAM] === "1" && canWrite && automation.isActive && automation.triggerType === DORMANT_TRIGGER;
  const dormantCount = asked ? await getDormantCount(orgId, automation.entity) : null;
  const askDormant = shouldAskDormant({
    asked,
    isActive: automation.isActive,
    triggerType: automation.triggerType,
    dormantFrom: automation.dormantFrom,
    today,
    count: dormantCount,
  });
  const missingReason = actionsMissingReason(automation.actions, lookups);
  const hasWait = automation.actions.some((a) => a.type === "wait");

  return (
    <div className="space-y-5">
      <div>
        <Link href={paths.settingsAutomations(orgId)} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink">
          <BackIcon className="size-4" />
          כל האוטומציות
        </Link>
        <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold leading-tight break-words">
          {automation.name}
          {automation.isActive ? <Badge tone="success">פעילה</Badge> : <Badge>כבויה</Badge>}
        </h1>
        {/* PRM-01: an unknown last editor reads "לא ידוע" (owner) */}
        <p className="mt-1 text-sm text-ink-soft">{ruleAuthorshipLine(automation.createdBy, automation.updatedBy, people)}</p>
      </div>

      {/* AUT-10: a dormant rule that waits is not run on the customers already dormant (the run would be in this session) */}
      {askDormant && dormantCount && hasWait ? (
        <p role="note" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          {DORMANT_WAIT_LINE}
        </p>
      ) : askDormant && dormantCount ? (
        <DormantActivationDialog orgId={orgId} automationId={automation.id} count={dormantCount} />
      ) : null}

      {missingReason.length > 0 ? (
        <p role="note" className="flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          האוטומציה מעבירה ליד ל&quot;לא רלוונטי&quot; בלי סיבה מהרשימה. היא ממשיכה לרוץ והסיבה נשארת ריקה. כדאי להשלים סיבה.
          {canWrite ? (
            <Link href={paths.settingsAutomationEdit(orgId, automation.id)} className="font-medium underline underline-offset-4">
              לבחירת סיבה
            </Link>
          ) : null}
        </p>
      ) : null}

      <Card aria-labelledby="rule-title">
        <CardHeader
          id="rule-title"
          title="מה היא עושה"
          action={
            canWrite ? (
              <span className="flex flex-wrap gap-2">
                <Link href={paths.settingsAutomationEdit(orgId, automation.id)} className={buttonClasses("secondary", "sm")}>
                  עריכה
                </Link>
                <ActionButton action={setAutomationActiveAction.bind(null, orgId, automation.id, !automation.isActive)} pendingText="מעדכנים…">
                  {automation.isActive ? "כיבוי" : "הפעלה"}
                </ActionButton>
              </span>
            ) : null
          }
        />
        <CardBody className="space-y-3 text-md">
          <p>
            <span className="font-semibold">כאשר </span>
            {description.when}
          </p>
          {description.conditions.length > 0 ? (
            <div>
              <p className="font-semibold">אם</p>
              <ul className="ms-5 list-disc">
                {description.conditions.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {automation.triggerType === DORMANT_TRIGGER && automation.isActive && automation.dormantFrom ? (
            <p className="text-sm text-ink-soft">רצה על לקוחות שהפכו לרדומים מ-{formatDate(`${automation.dormantFrom}T12:00:00Z`)}, יום ההפעלה.</p>
          ) : null}
          <div>
            <p className="font-semibold">אז</p>
            {/* AUT-13 (owner (601) ב): the same cards as the builder, read only */}
            <div className="mt-2">
              <FlowView steps={automation.actions} texts={description.actions} />
            </div>
          </div>
        </CardBody>
      </Card>

      {canWrite ? (
        <Card aria-labelledby="test-title">
          <CardHeader id="test-title" title="הרצה על רשומה אחת" />
          <CardBody>
            <TestRunForm orgId={orgId} automationId={automation.id} records={records} />
          </CardBody>
        </Card>
      ) : null}

      <Card aria-labelledby="runs-title">
        <CardHeader id="runs-title" title="יומן הרצות" />
        {runs.length === 0 ? (
          <CardBody>
            <p className="text-md text-ink-soft">עוד לא רצה.</p>
          </CardBody>
        ) : (
          <ul className="divide-y divide-line">
            {runs.map((run) => {
              const status = RUN_STATUS[run.status as keyof typeof RUN_STATUS] ?? RUN_STATUS.skipped;
              const recordPath = RECORD_PATH[run.entityType as keyof typeof RECORD_PATH];
              const retry = retryLine(run, run.nextRetryAt ? formatDateTime(run.nextRetryAt) : null);
              return (
                <li key={run.id} className="space-y-1 px-4 py-3 sm:px-5">
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    <Badge tone={status.tone}>{quotaSkipLabel(run) ?? (waitingForAi(run) ? WAITING_FOR_AI_LABEL : status.label)}</Badge>
                    <span className="text-ink-soft">{formatDateTime(run.createdAt)}</span>
                    {run.versionNo ? <span className="text-ink-soft">גרסה {run.versionNo}</span> : null}
                    {recordPath ? (
                      <Link href={recordPath(orgId, run.entityId)} className="text-accent underline underline-offset-4">
                        לרשומה
                      </Link>
                    ) : run.entityType === "task" ? (
                      <Link href={paths.tasks(orgId)} className="text-accent underline underline-offset-4">
                        למשימות
                      </Link>
                    ) : null}
                  </p>
                  {run.steps.some((s) => s.status !== "ok" || s.warning || s.action === "wait" || s.action === "branch" || s.ai) ? (
                    <ul className="text-sm">
                      {run.steps.map((step, i) => (
                        <li key={i} className={step.status !== "ok" ? "text-danger" : step.warning || step.ai === "failed" || step.ai === "refused" ? "text-warning" : "text-ink-soft"}>
                          {ACTION_LABELS[step.action as ActionType] ?? FLOW_LOG_LABELS[step.action ?? ""] ?? "הרצה"}:{" "}
                          {step.status !== "ok"
                            ? (STEP_ERRORS[step.error ?? ""] ?? step.error ?? "נכשל")
                            : step.warning
                              ? stepWarningTexts(step).join(" · ")
                              : (aiStepLogText(step) ?? flowLogText(step, formatDateTime) ?? "בוצע")}
                          {step.attempt ? ` (ניסיון ${step.attempt})` : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {retry ? <p className="text-sm text-ink-soft">{retry}</p> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {versions.length > 0 ? (
        <Card aria-labelledby="versions-title">
          <CardHeader id="versions-title" title="גרסאות" />
          <p className="px-4 pt-3 text-sm text-ink-soft sm:px-5">
            כל שמירה של האוטומציה נשמרת כגרסה, עד {KEPT_VERSIONS} הגרסאות האחרונות. חזרה לגרסה שומרת אותה כגרסה חדשה, והאוטומציה נשארת פעילה או
            כבויה כמו עכשיו. הרצות שממתינות ממשיכות לפי הגרסה שבה התחילו.
          </p>
          <ul className="divide-y divide-line">
            {versions.map((version, index) => {
              const summary = describeRule(
                { entity: automation.entity, triggerType: version.triggerType, triggerConfig: version.triggerConfig, conditions: version.conditions, actions: version.actions },
                lookups,
              );
              return (
                <li key={version.versionNo} className="space-y-1 px-4 py-3 sm:px-5">
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-semibold">גרסה {version.versionNo}</span>
                    {index === 0 ? <Badge tone="success">הנוכחית</Badge> : null}
                    <span className="text-ink-soft">
                      {formatDateTime(version.savedAt)} · {versionSaver(version.savedBy, people)}
                    </span>
                    {version.restoredFrom ? <span className="text-ink-soft">(חזרה לגרסה {version.restoredFrom})</span> : null}
                  </p>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-accent">מה היה בגרסה</summary>
                    <div className="mt-1 space-y-1 text-ink-soft">
                      <p>שם: {version.name}</p>
                      <p>כאשר {summary.when}</p>
                      {summary.conditions.length > 0 ? <p>אם {summary.conditions.join(" · ")}</p> : null}
                      <ol className="ms-5 list-decimal">
                        {summary.actions.map((a, i) => (
                          <li key={i}>{a}</li>
                        ))}
                      </ol>
                    </div>
                  </details>
                  {canWrite && index > 0 ? (
                    <ActionButton
                      action={restoreAutomationVersionAction.bind(null, orgId, automation.id, version.versionNo)}
                      pendingText="חוזרים לגרסה…"
                      variant="secondary"
                      confirm={`לחזור לגרסה ${version.versionNo}? מה שיש עכשיו יישמר כגרסה קודמת.`}
                    >
                      חזרה לגרסה {version.versionNo}
                    </ActionButton>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {canWrite ? (
        <ActionButton
          action={deleteAutomationAction.bind(null, orgId, automation.id)}
          pendingText="מוחקים…"
          variant="danger-ghost"
          confirm={`למחוק את האוטומציה "${automation.name}" ואת היומן שלה?`}
        >
          מחיקה
        </ActionButton>
      ) : null}
    </div>
  );
}
