import type { ReactNode } from "react";
import Link from "next/link";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { projectSettingsPath } from "@/features/projects/paths";
import { getProjectsAccess } from "@/features/projects/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";

type Props = { children: ReactNode; params: Promise<{ orgId: string }> };

// PRJ-01 (owner (902) ב): the projects pages show only while the plan holds `projects` and the business switched the module
// on. A layout hides; it does not guard: RLS and the database's checks decide every read and write.
export default async function ProjectsLayout({ children, params }: Props) {
  const { orgId } = await params;
  const access = await getProjectsAccess(orgId);
  if (access.on) return children;
  const context = await getOrgContext(orgId);
  const canChange = isAdminRole(context.role) && context.canWrite;
  return (
    <>
      <PageHeader title="פרויקטים" />
      <Card>
        <CardBody className="space-y-3">
          {access.inPlan ? (
            <>
              <p>מודול הפרויקטים כבוי בעסק הזה.</p>
              {canChange ? (
                <p>
                  <Link href={projectSettingsPath(orgId)} className="font-medium text-accent underline underline-offset-4">
                    להפעלת המודול בהגדרות הפרויקטים
                  </Link>
                </p>
              ) : (
                <p className="text-ink-soft">להפעלה, פנו לבעלים או למנהלי המערכת של העסק.</p>
              )}
            </>
          ) : (
            <p>פרויקטים לא כלולים בחבילה של העסק.</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
