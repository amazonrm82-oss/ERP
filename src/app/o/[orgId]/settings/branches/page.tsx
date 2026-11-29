import type { Metadata } from "next";

import { TextLink } from "@/components/ui/text-link";
import { listRoutingRules } from "@/features/lead-distribution/queries";
import { distributionSettingsPath } from "@/features/lead-distribution/paths";
import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { BuildingIcon } from "@/components/ui/icons";
import { deleteBranchAction, setBranchActiveAction } from "@/features/branches/actions";
import { BranchForm } from "@/features/branches/components/branch-form";
import { MemberDefaultForm } from "@/features/branches/components/member-default-form";
import { BRANCHES_MAX, hoursLines } from "@/features/branches/model";
import { listBranches, listMemberDefaultBranches } from "@/features/branches/queries";
import { readWorkingHours, WEEKDAYS } from "@/features/profile/working-hours";
import { isAdminRole } from "@/features/settings/permissions";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "סניפים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * BRN-01: the business's branches (display only: a branch gives no rights) and each member's default branch. Every member
 * reads them; owners and admins of a writable business whose plan holds `branches` add and change branches; without the
 * key they may still switch one off and remove it. A member sets their own default branch; owners and admins anyone's.
 */
export default async function BranchesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, branches, defaults, members, inPlan, rules] = await Promise.all([
    getOrgContext(orgId),
    listBranches(orgId),
    listMemberDefaultBranches(orgId),
    listMembers(orgId),
    orgHasFeature(orgId, "branches"),
    // BRN-02 (owner (545) ב): a branch a distribution rule uses cannot be removed
    listRoutingRules(orgId),
  ]);
  const ruleCount = (branchId: string) => rules.filter((rule) => rule.branchId === branchId).length;
  const admin = isAdminRole(context.role);
  const manageable = admin && context.canWrite;
  const editable = manageable && inPlan;
  const active = members.filter((member) => member.status === "active");
  const memberChoices = active.map((member) => ({ userId: member.userId, name: member.name }));
  const names = new Map(members.map((member) => [member.userId, member.name]));
  const options = branches.map((branch) => ({ id: branch.id, name: branch.name, isActive: branch.isActive }));
  // whose default this person may set: everyone for an owner or admin, else only themselves
  const defaultRows = admin ? active : active.filter((member) => member.userId === context.user.id);
  const canSetDefaults = context.canWrite && inPlan && options.some((option) => option.isActive);

  return (
    <div className="space-y-4">
      <Card aria-labelledby="branches-title">
        <CardHeader id="branches-title" title="סניפים" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>סניף מופיע על לידים, עסקאות, פגישות ומסמכים, ואפשר לסנן לפיו ברשימות וביומן. סניף לא נותן ולא לוקח הרשאות: כל אחד רואה מה שראה עד היום.</p>
          <p>רשומה חדשה בלי סניף מקבלת את סניף ברירת המחדל של האחראי עליה, ואם אין אחראי, של מי שיצר אותה.</p>
          {!inPlan ? <p className="text-ink">סניפים כלולים בחבילת Business. בלי החבילה הסניפים שכבר נשמרו נשארים ברשומות, ואפשר רק לכבות ולמחוק סניפים.</p> : null}
        </CardBody>
      </Card>

      {branches.length === 0 ? (
        <Card>
          <EmptyState compact icon={<BuildingIcon />} title="עוד אין סניפים" description="בלי סניפים הכל עובד כמו היום." />
        </Card>
      ) : (
        <Card aria-labelledby="branches-list">
          <CardHeader id="branches-list" title="הסניפים של העסק" />
          <ol className="divide-y divide-line border-t border-line">
            {branches.map((branch) => {
              const lines = hoursLines(readWorkingHours(branch.workingHours), WEEKDAYS);
              const contact = branch.contactUserId ? (names.get(branch.contactUserId) ?? "משתמש שאינו פעיל") : null;
              return (
                <li key={`${branch.id}-${branch.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="break-words text-md font-medium text-ink">{branch.name}</p>
                    {branch.isActive ? null : <Badge>כבוי</Badge>}
                  </div>
                  <dl className="space-y-1 text-sm text-ink-soft">
                    {branch.address ? (
                      <div>
                        <dt className="inline">כתובת: </dt>
                        <dd className="inline break-words">{branch.address}</dd>
                      </div>
                    ) : null}
                    {branch.phone ? (
                      <div>
                        <dt className="inline">טלפון: </dt>
                        <dd className="inline" dir="ltr">
                          {branch.phone}
                        </dd>
                      </div>
                    ) : null}
                    {contact ? (
                      <div>
                        <dt className="inline">אחראי: </dt>
                        <dd className="inline">{contact}</dd>
                      </div>
                    ) : null}
                    {ruleCount(branch.id) > 0 ? (
                      <div>
                        <dt className="inline">כללי חלוקה: </dt>
                        <dd className="inline">
                          {ruleCount(branch.id) === 1 ? "כלל אחד משתמש בסניף" : `${ruleCount(branch.id)} כללים משתמשים בסניף`} (
                          <TextLink href={distributionSettingsPath(orgId)}>לכללי החלוקה</TextLink>). כדי למחוק את הסניף צריך קודם לשנות או למחוק אותם.
                        </dd>
                      </div>
                    ) : null}
                    {lines.length > 0 ? (
                      <div>
                        <dt>שעות פעילות:</dt>
                        {lines.map((line) => (
                          <dd key={line}>{line}</dd>
                        ))}
                      </div>
                    ) : null}
                  </dl>
                  {manageable ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {branch.isActive || inPlan ? (
                        <ActionButton action={setBranchActiveAction.bind(null, orgId, branch.id, !branch.isActive)} pendingText="מעדכנים…" variant="ghost" srLabel={branch.name}>
                          {branch.isActive ? "כיבוי" : "הפעלה"}
                        </ActionButton>
                      ) : null}
                      <ActionButton
                        action={deleteBranchAction.bind(null, orgId, branch.id)}
                        pendingText="מוחקים…"
                        variant="danger-ghost"
                        srLabel={branch.name}
                        confirm="למחוק את הסניף? הלידים, העסקאות, הפגישות והמסמכים שלו יישארו בלי סניף. אפשר במקום זה לכבות אותו."
                      >
                        מחיקה
                      </ActionButton>
                    </div>
                  ) : null}
                  {editable ? (
                    <details className="rounded-md border border-line">
                      <summary className="cursor-pointer px-3 py-2 text-sm text-accent-strong">עריכת הסניף</summary>
                      <div className="border-t border-line p-3">
                        <BranchForm orgId={orgId} branch={branch} members={memberChoices} />
                      </div>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </Card>
      )}

      {editable && branches.length < BRANCHES_MAX ? (
        <Card aria-labelledby="branches-new">
          <CardHeader id="branches-new" title="סניף חדש" />
          <CardBody>
            <BranchForm orgId={orgId} members={memberChoices} />
          </CardBody>
        </Card>
      ) : null}

      {canSetDefaults && defaultRows.length > 0 ? (
        <Card aria-labelledby="branches-defaults">
          <CardHeader id="branches-defaults" title={admin ? "סניף ברירת מחדל למשתמשים" : "סניף ברירת המחדל שלי"} />
          <CardBody className="space-y-4">
            <p className="text-sm text-ink-soft">ליד, עסקה, פגישה או מסמך חדשים בלי סניף מקבלים את הסניף הזה.</p>
            {defaultRows.map((member) => (
              <MemberDefaultForm key={member.userId} orgId={orgId} userId={member.userId} name={member.name} value={defaults.get(member.userId) ?? ""} options={options} />
            ))}
          </CardBody>
        </Card>
      ) : null}

      {!editable ? (
        <Card>
          <CardBody>
            <p className="text-sm text-ink-soft">
              {!admin ? "רק בעלים ומנהלי מערכת יכולים לשנות את הסניפים." : !context.canWrite ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "כדי להוסיף סניפים צריך חבילת Business."}
            </p>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
