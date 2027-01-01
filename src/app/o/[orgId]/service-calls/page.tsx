import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { OPEN_SERVICE_CALL_STATUSES, SERVICE_CALL_STATUS_LABELS } from "@/features/field-service/model";
import { assetsPath, newServiceCallPath, serviceCallPath, serviceCallsPath } from "@/features/field-service/paths";
import { listServiceCalls, SERVICE_CALL_LIST_LIMIT, SERVICE_CALL_SCOPE_LABELS, SERVICE_CALL_SCOPES, type ServiceCallScope } from "@/features/field-service/queries";
import { windowText } from "@/features/field-service/window";
import { getOrgContext } from "@/features/shell/queries";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "קריאות שירות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

// FSM-02: the service calls the user reads (RLS: the customer record's rule, or the call's technician), by arrival window.
export default async function ServiceCallsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, access] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId)]);
  const raw = firstParam(query.scope);
  const scope: ServiceCallScope = (SERVICE_CALL_SCOPES as readonly string[]).includes(raw) ? (raw as ServiceCallScope) : "open";
  const { items, more } = await listServiceCalls(orgId, { scope, userId: context.user.id });
  const canOpen = context.canWrite && access.inPlan;
  const tz = context.org.timeZone;

  return (
    <>
      <PageHeader
        title="קריאות שירות"
        description="קריאות לטכנאים: סוג, נכס, חלון הגעה וסטטוס."
        actions={
          <>
            <ButtonLink variant="secondary" href={assetsPath(orgId)}>
              נכסים מותקנים
            </ButtonLink>
            {canOpen ? <ButtonLink href={newServiceCallPath(orgId)}>קריאה חדשה</ButtonLink> : null}
          </>
        }
      />
      <div className="space-y-5">
        {!access.inPlan ? (
          <Card>
            <CardBody>
              <p>שירות שטח לא כלול בחבילה של העסק. אפשר לראות את הקריאות הקיימות, ואי אפשר לפתוח או לשנות קריאות.</p>
            </CardBody>
          </Card>
        ) : null}
        <Tabs label="תצוגת קריאות" items={SERVICE_CALL_SCOPES.map((s) => ({ href: `${serviceCallsPath(orgId)}?scope=${s}`, label: SERVICE_CALL_SCOPE_LABELS[s], current: s === scope }))} />
        {items.length === 0 ? (
          <EmptyState kind="start" title="אין קריאות להצגה" description={canOpen ? "קריאה נפתחת מפנייה, מעסקה, מכרטיס לקוח או מהכפתור \"קריאה חדשה\"." : undefined} />
        ) : (
          <Card>
            <Table caption="קריאות שירות" hideCaption>
              <thead>
                <tr>
                  <Th>קריאה</Th>
                  <Th>לקוח</Th>
                  <Th>חלון הגעה</Th>
                  <Th>טכנאי</Th>
                  <Th>סטטוס</Th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <Tr key={c.id}>
                    <Td>
                      <Link href={serviceCallPath(orgId, c.id)} className="font-medium text-accent underline-offset-4 hover:underline">
                        {c.typeName ?? "קריאת שירות"}
                      </Link>
                      {c.assetName ? <span className="block text-sm text-ink-soft">{c.assetName}</span> : null}
                    </Td>
                    <Td>{c.customerName ?? ""}</Td>
                    <Td>{windowText(c.window_start, c.window_end, tz)}</Td>
                    <Td>{c.technicianName ?? "בלי טכנאי"}</Td>
                    <Td>
                      <Badge tone={OPEN_SERVICE_CALL_STATUSES.includes(c.status) ? "warning" : "neutral"}>{SERVICE_CALL_STATUS_LABELS[c.status]}</Badge>
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        )}
        {more ? <p className="text-sm text-ink-soft">{`מוצגות ${SERVICE_CALL_LIST_LIMIT} הקריאות הראשונות.`}</p> : null}
      </div>
    </>
  );
}
