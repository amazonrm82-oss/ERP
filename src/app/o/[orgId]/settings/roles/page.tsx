import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { UsersIcon } from "@/components/ui/icons";
import { DeleteRoleButton } from "@/features/custom-roles/components/delete-role-button";
import { NewRoleForm } from "@/features/custom-roles/components/new-role-form";
import { customRolePath } from "@/features/custom-roles/paths";
import { canManageRoles, listCustomRoles, listMemberCustomRoles } from "@/features/custom-roles/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { ROLE_LABELS } from "@/features/shell/labels";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "תפקידים מותאמים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * PRM-03: custom roles. Every member reads the list; the owner, and an admin who holds no custom role, of a writable
 * business whose plan holds `custom_roles` add and change them; without the key a role can still be removed from members
 * and deleted. A custom role only narrows the built-in role it was cloned from (owner (588) א).
 */
export default async function CustomRolesPage({ params }: Props) {
  const { orgId } = await params;
  const [context, roles, held, inPlan] = await Promise.all([
    getOrgContext(orgId),
    listCustomRoles(orgId),
    listMemberCustomRoles(orgId),
    orgHasFeature(orgId, "custom_roles"),
  ]);
  const manager = canManageRoles(context.role, held.get(context.user.id) ?? null) && context.canWrite;
  const holders = (roleId: string) => [...held.values()].filter((id) => id === roleId).length;

  return (
    <div className="space-y-4">
      <Card aria-labelledby="roles-title">
        <CardHeader id="roles-title" title="תפקידים מותאמים" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>
            תפקיד מותאם משוכפל מאחד מהתפקידים המובנים ורק מצמצם אותו: מה רואים ועורכים בכל סוג רשומה, ואילו פעולות לא מותרות. הוא אף פעם
            לא נותן יותר ממה שהתפקיד המקורי נותן.
          </p>
          <p>נותנים תפקיד מותאם למשתמש בדף &quot;משתמשים&quot;. משתמש עם תפקיד מותאם ממשיך להחזיק בתפקיד המובנה שלו.</p>
          {!inPlan ? <p className="text-ink">תפקידים מותאמים כלולים מחבילת Pro. בלי החבילה התפקידים שכבר ניתנו ממשיכים לחול, ואפשר רק להסיר ולמחוק אותם.</p> : null}
          {!manager ? <p>תפקידים מותאמים מגדירים הבעלים ומנהלי מערכת שאין להם תפקיד מותאם.</p> : null}
        </CardBody>
      </Card>

      {manager && inPlan ? (
        <Card aria-labelledby="new-role-title">
          <CardHeader id="new-role-title" title="תפקיד חדש" />
          <CardBody>
            <NewRoleForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      <Card>
        {roles.length === 0 ? (
          <EmptyState title="עוד אין תפקידים מותאמים" icon={<UsersIcon />} compact />
        ) : (
          <ul className="divide-y divide-line">
            {roles.map((role) => (
              <li key={role.id} className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 font-medium">
                    <Link href={customRolePath(orgId, role.id)} className="text-accent-strong underline underline-offset-4">
                      {role.name}
                    </Link>
                    <Badge>משוכפל מ{ROLE_LABELS[role.baseRole]}</Badge>
                  </p>
                  <p className="text-sm text-ink-soft">{holders(role.id) === 0 ? "אין משתמשים עם התפקיד" : `${holders(role.id)} משתמשים`}</p>
                </div>
                {manager && holders(role.id) === 0 && (role.baseRole !== "admin" || context.role === "owner") ? <DeleteRoleButton orgId={orgId} roleId={role.id} name={role.name} /> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
