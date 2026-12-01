import type { Metadata } from "next";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { CheckSquareIcon } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/text-link";
import { deleteApprovalRuleAction, setApprovalRuleActiveAction } from "@/features/approvals/actions";
import { ApprovalRuleForm } from "@/features/approvals/components/approval-rule-form";
import { APPROVAL_RULES_MAX, approverText, KIND_LABELS, requesterRolesText, ruleConditionText } from "@/features/approvals/model";
import { approvalsPath } from "@/features/approvals/paths";
import { listApprovalRules } from "@/features/approvals/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "אישורים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * APR-01 / DSC-02 / QUO-20: when a quote needs an approval before it is sent, and who approves. Every member reads the
 * rules; owners and admins of a writable business whose plan holds `approvals` add them; switching one off and removing
 * one need no plan. The database applies them when a quote is marked as sent.
 */
export default async function ApprovalRulesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, rules, members, inPlan] = await Promise.all([getOrgContext(orgId), listApprovalRules(orgId), listMembers(orgId), orgHasFeature(orgId, "approvals")]);
  const admin = isAdminRole(context.role);
  const manageable = admin && context.canWrite;
  const editable = manageable && inPlan;
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const approvers = members.filter((member) => member.status === "active" && member.role !== "viewer").map((member) => ({ userId: member.userId, name: member.name }));

  return (
    <div className="space-y-4">
      <Card aria-labelledby="approvals-title">
        <CardHeader id="approvals-title" title="אישורים לפני שליחת הצעה" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>כלל אישור קובע מתי הצעת מחיר צריכה אישור לפני שמסמנים אותה כנשלחה: הנחה מעל אחוז מסוים, או הצעה מעל סכום מסוים. אפשר לקבוע תקרה שונה לכל תפקיד, למשל עובדים עד 10% ומנהלים עד 20%.</p>
          <p>מי ששולח מבקש אישור מדף ההצעה, והמאשר מקבל התראה ועונה מדף האישורים, גם מהטלפון. שינוי בהצעה אחרי האישור מבטל אותו. הכל נרשם ביומן הפעולות.</p>
          <p>
            <TextLink href={approvalsPath(orgId)}>לבקשות האישור</TextLink>
          </p>
          {!inPlan ? <p className="text-ink">תהליכי אישור כלולים בחבילות Pro ו-Business. בלי החבילה הכללים לא חלים, ואפשר רק לכבות ולמחוק אותם.</p> : null}
        </CardBody>
      </Card>

      {rules.length === 0 ? (
        <Card>
          <EmptyState compact icon={<CheckSquareIcon />} title="עוד אין כללי אישור" description="בלי כללים אפשר לשלוח כל הצעה בלי אישור." />
        </Card>
      ) : (
        <Card aria-labelledby="approvals-list">
          <CardHeader id="approvals-list" title="הכללים של העסק" />
          <ol className="divide-y divide-line border-t border-line">
            {rules.map((rule) => (
              <li key={`${rule.id}-${rule.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="break-words text-md font-medium text-ink">{KIND_LABELS[rule.kind]}</p>
                  {rule.isActive ? null : <Badge>כבוי</Badge>}
                </div>
                <dl className="space-y-1 text-sm text-ink-soft">
                  <div>
                    <dt className="inline">מתי: </dt>
                    <dd className="inline">{ruleConditionText(rule)}</dd>
                  </div>
                  <div>
                    <dt className="inline">למי: </dt>
                    <dd className="inline">{requesterRolesText(rule.requesterRoles)}</dd>
                  </div>
                  <div>
                    <dt className="inline">מי מאשר: </dt>
                    <dd className="inline">{approverText(rule, names)}</dd>
                  </div>
                </dl>
                {manageable ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {rule.isActive || inPlan ? (
                      <ActionButton action={setApprovalRuleActiveAction.bind(null, orgId, rule.id, !rule.isActive)} pendingText="מעדכנים…" variant="ghost" srLabel={ruleConditionText(rule)}>
                        {rule.isActive ? "כיבוי" : "הפעלה"}
                      </ActionButton>
                    ) : null}
                    <ActionButton
                      action={deleteApprovalRuleAction.bind(null, orgId, rule.id)}
                      pendingText="מוחקים…"
                      variant="danger-ghost"
                      srLabel={ruleConditionText(rule)}
                      confirm="למחוק את הכלל? בקשות שכבר נשלחו לפיו נשארות כמו שהן."
                    >
                      מחיקה
                    </ActionButton>
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
        </Card>
      )}

      {editable && rules.length < APPROVAL_RULES_MAX ? (
        <Card aria-labelledby="approvals-new">
          <CardHeader id="approvals-new" title="כלל חדש" />
          <CardBody>
            <ApprovalRuleForm orgId={orgId} members={approvers} />
          </CardBody>
        </Card>
      ) : null}

      {!editable ? (
        <Card>
          <CardBody>
            <p className="text-sm text-ink-soft">
              {!admin ? "רק בעלים ומנהלי מערכת יכולים לשנות את כללי האישור." : !context.canWrite ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "כדי להוסיף כללי אישור צריך חבילת Pro או Business."}
            </p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
