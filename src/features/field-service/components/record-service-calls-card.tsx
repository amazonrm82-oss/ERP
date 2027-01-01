import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { getFieldServiceAccess } from "../access";
import { OPEN_SERVICE_CALL_STATUSES, SERVICE_CALL_STATUS_LABELS } from "../model";
import { newServiceCallPath, serviceCallPath, serviceCallsPath, type ServiceCallFrom } from "../paths";
import { listServiceCalls } from "../queries";
import { windowText } from "../window";

type Props = { orgId: string; subject: ServiceCallFrom; canCreate: boolean; timeZone: string };

/** FSM-02: the service calls of a contact, company, deal, ticket or asset, and "פתיחת קריאת שירות". Hidden while empty and closed. */
export async function RecordServiceCallsCard({ orgId, subject, canCreate, timeZone }: Props) {
  const access = await getFieldServiceAccess(orgId);
  const { items, more } = await listServiceCalls(orgId, { subject });
  const mayOpen = canCreate && access.inPlan;
  if (items.length === 0 && !mayOpen) return null;
  return (
    <Card aria-labelledby={`service-calls-${subject.id}`}>
      <CardHeader id={`service-calls-${subject.id}`} title="קריאות שירות" />
      <CardBody className="space-y-3">
        {items.length > 0 ? (
          <ul className="space-y-2">
            {items.map((call) => (
              <li key={call.id} className="flex flex-wrap items-center gap-2">
                <Link href={serviceCallPath(orgId, call.id)} className="break-words text-accent-strong hover:underline">
                  {call.typeName ?? "קריאת שירות"}
                </Link>
                <Badge tone={OPEN_SERVICE_CALL_STATUSES.includes(call.status) ? "warning" : "neutral"}>{SERVICE_CALL_STATUS_LABELS[call.status]}</Badge>
                {call.window_start ? <span className="text-sm text-ink-soft">{windowText(call.window_start, call.window_end, timeZone)}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-soft">אין קריאות שירות.</p>
        )}
        {more ? (
          <Link href={serviceCallsPath(orgId)} className="text-sm text-accent-strong hover:underline">
            לכל הקריאות
          </Link>
        ) : null}
        {mayOpen ? (
          <ButtonLink href={newServiceCallPath(orgId, subject)} variant="secondary" size="sm">
            פתיחת קריאת שירות
          </ButtonLink>
        ) : null}
      </CardBody>
    </Card>
  );
}
