import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { ServiceCallTypes } from "@/features/field-service/components/service-call-types";
import { assetsPath, serviceCallsPath } from "@/features/field-service/paths";
import { listServiceCallTypes } from "@/features/field-service/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "שירות שטח" };

type Props = { params: Promise<{ orgId: string }> };

// FSM-01 / FSM-02: the field service settings: the types of service calls (a managed list of owners and admins), and the
// way to the assets and the calls.
export default async function FieldServiceSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const [context, access, types] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId), listServiceCallTypes(orgId)]);
  const canEdit = isAdminRole(context.role) && context.canWrite;
  return (
    <>
      <PageHeader title="שירות שטח" description="נכסים מותקנים אצל לקוחות וקריאות שירות לטכנאים." back={{ href: paths.settings(orgId), label: "הגדרות" }} />
      <div className="space-y-5">
        {!access.inPlan ? (
          <Card>
            <CardBody>
              <p>שירות שטח לא כלול בחבילה של העסק. אפשר לראות נכסים וקריאות שכבר נרשמו.</p>
            </CardBody>
          </Card>
        ) : null}
        <Card>
          <CardBody className="flex flex-wrap gap-4">
            <Link href={assetsPath(orgId)} className="text-accent-strong hover:underline">
              נכסים מותקנים
            </Link>
            <Link href={serviceCallsPath(orgId)} className="text-accent-strong hover:underline">
              קריאות שירות
            </Link>
          </CardBody>
        </Card>
        <Card aria-labelledby="service-call-types">
          <CardHeader id="service-call-types" title="סוגי קריאות" />
          <CardBody className="space-y-3">
            <p className="text-sm text-ink-soft">סוג שיש לו קריאות לא נמחק: מכבים אותו, והוא נשאר בקריאות שכבר נפתחו.</p>
            <ServiceCallTypes orgId={orgId} items={types} canEdit={canEdit} />
          </CardBody>
        </Card>
      </div>
    </>
  );
}
