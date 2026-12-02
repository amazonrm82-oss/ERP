import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { listCustomRoles } from "@/features/custom-roles/queries";
import { listPipelines } from "@/features/deals/queries";
import { openPipelineAccessAction, removePipelineAccessAction } from "@/features/pipeline-access/actions";
import { PipelineAccessForm } from "@/features/pipeline-access/components/access-form";
import { ACCESS_LEVEL_LABELS, type PipelineAccessRule } from "@/features/pipeline-access/model";
import { listPipelineAccess, listRestrictedPipelines } from "@/features/pipeline-access/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { ROLE_LABELS } from "@/features/shell/labels";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "הרשאות לפי תהליך מכירה" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * PRM-04 (owner (589) ב): per sales process, who sees its deals and who edits them. A process with no rule is open as
 * before; with a rule, only those it names see it. Owners and admins always see and edit everything. Every member reads
 * the rules; owners and admins of a writable business whose plan holds `granular_permissions` add them.
 */
export default async function PipelineAccessPage({ params }: Props) {
  const { orgId } = await params;
  const [context, pipelines, rules, roles, members, inPlan, restricted] = await Promise.all([
    getOrgContext(orgId),
    listPipelines(orgId),
    listPipelineAccess(orgId),
    listCustomRoles(orgId),
    listMembers(orgId),
    orgHasFeature(orgId, "granular_permissions"),
    listRestrictedPipelines(orgId),
  ]);
  const manageable = isAdminRole(context.role) && context.canWrite;
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const roleNames = new Map(roles.map((r) => [r.id, r.name]));
  const subject = (rule: PipelineAccessRule) =>
    rule.subjectKind === "role" && rule.role
      ? `תפקיד: ${ROLE_LABELS[rule.role]}`
      : rule.subjectKind === "custom_role"
        ? `תפקיד מותאם: ${roleNames.get(rule.customRoleId ?? "") ?? "—"}`
        : (names.get(rule.userId ?? "") ?? "משתמש");
  const active = members.filter((m) => m.status === "active" && m.role !== "owner" && m.role !== "admin");

  return (
    <div className="space-y-4">
      <Card aria-labelledby="pa-title">
        <CardHeader id="pa-title" title="הרשאות לפי תהליך מכירה" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>תהליך מכירה בלי כללים פתוח לכולם כמו היום. ברגע שיש לו כלל, רק מי שהכללים שלו מזכירים רואה את העסקאות שבו, ורק &quot;צפייה ועריכה&quot; מאפשר לשנות אותן.</p>
          <p>בעלים ומנהלי מערכת תמיד רואים ועורכים הכול. כלל רק מצמצם: הוא לא נותן גישה למי שהתפקיד שלו לא נותן.</p>
          <p>כשמסירים את הכלל האחרון, תהליך המכירה נשאר סגור עד שפותחים אותו לכולם בכפתור.</p>
          {!inPlan ? <p className="text-ink">הרשאות לפי תהליך מכירה כלולות מחבילת Pro. בלי החבילה הכללים שכבר נשמרו ממשיכים לחול, ואפשר רק להסיר אותם.</p> : null}
        </CardBody>
      </Card>
      {manageable && inPlan && pipelines.length > 0 ? (
        <Card aria-labelledby="pa-new">
          <CardHeader id="pa-new" title="כלל חדש" />
          <CardBody>
            <PipelineAccessForm
              orgId={orgId}
              pipelines={pipelines}
              customRoles={roles.filter((r) => r.baseRole !== "admin").map((r) => ({ id: r.id, name: r.name }))}
              members={active.map((m) => ({ userId: m.userId, name: m.name }))}
            />
          </CardBody>
        </Card>
      ) : null}
      {pipelines.map((pipeline) => {
        const own = rules.filter((rule) => rule.pipelineId === pipeline.id);
        return (
          <Card key={pipeline.id} aria-labelledby={`pa-${pipeline.id}`}>
            <CardHeader id={`pa-${pipeline.id}`} title={pipeline.name} />
            <CardBody>
              {own.length === 0 && restricted.has(pipeline.id) ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-ink-soft">סגור: אין כללים, ולכן רק בעלים ומנהלי מערכת רואים את העסקאות.</p>
                  {manageable ? (
                    <ActionButton action={openPipelineAccessAction.bind(null, orgId, pipeline.id)} pendingText="פותחים…" variant="secondary" srLabel={pipeline.name}>
                      פתיחה לכולם
                    </ActionButton>
                  ) : null}
                </div>
              ) : own.length === 0 ? (
                <p className="text-ink-soft">אין כללים: כל מי שהתפקיד שלו מאפשר רואה את העסקאות.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {own.map((rule) => (
                    <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span>
                        {subject(rule)} · {ACCESS_LEVEL_LABELS[rule.level]}
                      </span>
                      {manageable ? (
                        <ActionButton action={removePipelineAccessAction.bind(null, orgId, rule.id)} pendingText="מסירים…" variant="ghost" srLabel={subject(rule)}>
                          הסרה
                        </ActionButton>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
