import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { RoleMatrixForm } from "@/features/custom-roles/components/role-matrix-form";
import { customRolesPath } from "@/features/custom-roles/paths";
import { canManageRoles, listCustomRoles, listMemberCustomRoles } from "@/features/custom-roles/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { ROLE_LABELS } from "@/features/shell/labels";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "תפקיד מותאם" };

type Props = { params: Promise<{ orgId: string; roleId: string }> };

// PRM-03: one custom role's matrix (read only to whoever may not manage roles).
export default async function CustomRolePage({ params }: Props) {
  const { orgId, roleId } = await params;
  if (!isUuid(roleId)) notFound();
  const [context, roles, held, inPlan] = await Promise.all([
    getOrgContext(orgId),
    listCustomRoles(orgId),
    listMemberCustomRoles(orgId),
    orgHasFeature(orgId, "custom_roles"),
  ]);
  const role = roles.find((r) => r.id === roleId);
  if (!role) notFound();
  // an admin-based role is the owner's alone (review M4)
  const canEdit =
    canManageRoles(context.role, held.get(context.user.id) ?? null) && context.canWrite && inPlan && (role.baseRole !== "admin" || context.role === "owner");

  return (
    <>
      <PageHeader
        title={role.name}
        description={`משוכפל מ${ROLE_LABELS[role.baseRole]}. כל בחירה רק מצמצמת את התפקיד המקורי.`}
        back={{ href: customRolesPath(orgId), label: "תפקידים מותאמים" }}
      />
      <Card className="max-w-4xl">
        <CardBody>
          <RoleMatrixForm
            orgId={orgId}
            roleId={role.id}
            name={role.name}
            baseRole={role.baseRole}
            scopes={role.scopes}
            denied={role.denied}
            canEdit={canEdit}
          />
        </CardBody>
      </Card>
    </>
  );
}
