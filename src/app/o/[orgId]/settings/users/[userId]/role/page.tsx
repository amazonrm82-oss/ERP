import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { MemberRoleForm } from "@/features/custom-roles/components/member-role-form";
import { canManageRoles, listCustomRoles, listMemberCustomRoles } from "@/features/custom-roles/queries";
import { listMembers, orgHasFeature } from "@/features/settings/queries";
import { ROLE_LABELS } from "@/features/shell/labels";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "תפקיד מותאם" };

type Props = { params: Promise<{ orgId: string; userId: string }> };

// PRM-03: give a member a custom role cloned from their own role, or take it away.
export default async function MemberCustomRolePage({ params }: Props) {
  const { orgId, userId } = await params;
  if (!isUuid(userId)) notFound();
  const [context, members, roles, held, inPlan] = await Promise.all([
    getOrgContext(orgId),
    listMembers(orgId),
    listCustomRoles(orgId),
    listMemberCustomRoles(orgId),
    orgHasFeature(orgId, "custom_roles"),
  ]);
  const person = members.find((m) => m.userId === userId);
  if (!person) notFound();
  const back = { href: paths.settingsUsers(orgId), label: "משתמשים" };
  const title = `תפקיד מותאם: ${person.name}`;
  const current = held.get(userId) ?? null;
  const manager = canManageRoles(context.role, held.get(context.user.id) ?? null) && context.canWrite;
  if (person.role === "owner" || userId === context.user.id || (person.role === "admin" && context.role !== "owner")) {
    return (
      <>
        <PageHeader title={title} back={back} />
        <p>{person.role === "owner" ? "לבעלים אין תפקיד מותאם." : "את התפקיד המותאם של המשתמש הזה משנים הבעלים בלבד."}</p>
      </>
    );
  }
  // a role held from before stays listed; new ones only from the member's own role
  const options = roles.filter((role) => role.baseRole === person.role || role.id === current).map((role) => ({ id: role.id, name: role.name }));

  return (
    <>
      <PageHeader
        title={title}
        description={`התפקיד המובנה: ${ROLE_LABELS[person.role]}. תפקיד מותאם רק מצמצם אותו.`}
        back={back}
      />
      {!inPlan ? <p className="mb-4 text-sm text-ink-soft">תפקידים מותאמים כלולים מחבילת Pro. בלי החבילה אפשר רק להסיר תפקיד מותאם.</p> : null}
      <Card className="max-w-xl">
        <CardBody>
          {options.length === 0 && current === null ? (
            <p className="text-ink-soft">אין תפקיד מותאם שמשוכפל מ{ROLE_LABELS[person.role]}. מגדירים אותו בהגדרות &gt; תפקידים מותאמים.</p>
          ) : (
            <MemberRoleForm orgId={orgId} userId={userId} current={current} options={options} canEdit={manager} />
          )}
        </CardBody>
      </Card>
    </>
  );
}
