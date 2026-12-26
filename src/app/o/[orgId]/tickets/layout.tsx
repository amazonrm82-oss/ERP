import type { ReactNode } from "react";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { ModuleOff } from "@/features/modules/components/module-off";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";

type Props = { children: ReactNode; params: Promise<{ orgId: string }> };

// TKT-01: the tickets pages show while the plan holds `tickets` and the business switched the module on. Without the key
// (review LOW 4) the tickets that exist stay readable and nothing new can be opened or changed from these screens; the
// database still refuses a new ticket (hint feature:tickets). Switched off while in the plan: the module-off card. A layout
// hides; it does not guard: RLS and the plan check in the database decide every read and write.
export default async function TicketsLayout({ children, params }: Props) {
  const { orgId } = await params;
  const access = await getTicketsAccess(orgId);
  if (access.on) return children;
  if (!access.inPlan) {
    return (
      <>
        <Card className="mb-5">
          <CardBody>
            <p>פניות שירות לא כלולות בחבילה של העסק. אפשר לראות את הפניות הקיימות, ואי אפשר לפתוח או לשנות פניות. כדי לחזור לעבוד עם פניות, שדרגו את החבילה.</p>
          </CardBody>
        </Card>
        {children}
      </>
    );
  }
  const context = await getOrgContext(orgId);
  return (
    <>
      <PageHeader title="פניות שירות" />
      <ModuleOff orgId={orgId} title="מודול פניות השירות" canChange={isAdminRole(context.role) && context.canWrite} />
    </>
  );
}
