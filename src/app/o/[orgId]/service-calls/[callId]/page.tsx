import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getFieldServiceAccess } from "@/features/field-service/access";
import { ServiceCallForm } from "@/features/field-service/components/service-call-form";
import { ServiceCallDeleteButton, ServiceCallStatusButtons } from "@/features/field-service/components/service-call-controls";
import { SERVICE_CALL_SOURCE_LABELS, SERVICE_CALL_STATUS_LABELS } from "@/features/field-service/model";
import { assetPath, serviceCallsPath } from "@/features/field-service/paths";
import { getServiceCall, linkedNames, listAssets, listServiceCallTypes, listTechnicians } from "@/features/field-service/queries";
import { windowFields, windowText } from "@/features/field-service/window";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { ticketPath } from "@/features/tickets/paths";
import { formatDateTime } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "קריאת שירות" };

type Props = { params: Promise<{ orgId: string; callId: string }> };

// FSM-02: one service call: the quick status moves (its technician too), and its details for whoever may edit its
// customer record (RLS and the database's guard decide the save).
export default async function ServiceCallPage({ params }: Props) {
  const { orgId, callId } = await params;
  if (!isUuid(callId)) notFound();
  const [context, access, terms] = await Promise.all([getOrgContext(orgId), getFieldServiceAccess(orgId), getOrgTerms(orgId)]);
  const call = await getServiceCall(orgId, callId);
  if (!call) notFound();
  const tz = context.org.timeZone;
  const [types, technicians, names] = await Promise.all([listServiceCallTypes(orgId), listTechnicians(orgId), linkedNames(orgId, [call])]);
  const customer = call.contact_id ? { kind: "contact" as const, id: call.contact_id } : call.company_id ? { kind: "company" as const, id: call.company_id } : undefined;
  const assets = (await listAssets(orgId, customer ? { subject: customer } : {})).items.map((a) => ({ id: a.id, name: a.name }));
  if (call.asset_id && call.assetName && !assets.some((a) => a.id === call.asset_id)) assets.unshift({ id: call.asset_id, name: call.assetName });
  const choice = (id: string | null, map: Map<string, string>) => (id && map.has(id) ? { id, label: map.get(id) || "ללא שם" } : null);
  const contact = choice(call.contact_id, names.contacts);
  const company = choice(call.company_id, names.companies);
  const deal = choice(call.deal_id, names.deals);
  const mayWrite = context.canWrite && access.inPlan;
  const isTechnician = call.technician_id === context.user.id;

  return (
    <>
      <PageHeader
        title={call.typeName ?? "קריאת שירות"}
        description={[SERVICE_CALL_STATUS_LABELS[call.status], call.window_start ? windowText(call.window_start, call.window_end, tz) : null, `נפתחה ${SERVICE_CALL_SOURCE_LABELS[call.source]} ${formatDateTime(call.created_at)}`]
          .filter(Boolean)
          .join(" · ")}
        back={{ href: serviceCallsPath(orgId), label: "קריאות שירות" }}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          {mayWrite ? (
            <Card aria-labelledby="call-status">
              <CardHeader id="call-status" title="עדכון סטטוס" />
              <CardBody>
                <ServiceCallStatusButtons orgId={orgId} callId={call.id} status={call.status} />
              </CardBody>
            </Card>
          ) : null}
          <Card>
            <CardBody>
              {mayWrite && !isTechnician ? (
                <ServiceCallForm
                  orgId={orgId}
                  callId={call.id}
                  initial={{
                    type_id: call.type_id ?? "",
                    asset_id: call.asset_id ?? "",
                    technician_id: call.technician_id ?? "",
                    status: call.status,
                    description: call.description ?? "",
                    ...windowFields(call.window_start, call.window_end, tz),
                    contact,
                    company,
                    deal,
                    ticket_id: call.ticket_id ?? "",
                    source: call.source,
                  }}
                  types={types.map((t) => ({ id: t.id, name: t.name, isActive: t.is_active }))}
                  technicians={technicians}
                  assets={assets}
                  terms={{ contact: terms.contact.singular, deal: terms.deal.singular }}
                />
              ) : (
                <dl className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <dt className="text-ink-soft">טכנאי</dt>
                    <dd>{call.technicianName ?? "בלי טכנאי"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">חלון הגעה</dt>
                    <dd>{call.window_start ? windowText(call.window_start, call.window_end, tz) : "—"}</dd>
                  </div>
                  {call.description ? (
                    <div className="sm:col-span-2">
                      <dt className="text-ink-soft">תיאור</dt>
                      <dd className="whitespace-pre-line break-words">{call.description}</dd>
                    </div>
                  ) : null}
                </dl>
              )}
            </CardBody>
          </Card>
        </div>
        <Card aria-labelledby="call-links">
          <CardHeader id="call-links" title="מקושר אל" />
          <CardBody className="space-y-2">
            {contact ? (
              <p>
                <span className="text-ink-soft">{`${terms.contact.singular}: `}</span>
                <Link href={paths.contact(orgId, contact.id)} className="text-accent-strong hover:underline">
                  {contact.label}
                </Link>
              </p>
            ) : null}
            {company ? (
              <p>
                <span className="text-ink-soft">חברה: </span>
                <Link href={paths.company(orgId, company.id)} className="text-accent-strong hover:underline">
                  {company.label}
                </Link>
              </p>
            ) : null}
            {deal ? (
              <p>
                <span className="text-ink-soft">{`${terms.deal.singular}: `}</span>
                <Link href={paths.deal(orgId, deal.id)} className="text-accent-strong hover:underline">
                  {deal.label}
                </Link>
              </p>
            ) : null}
            {call.asset_id && call.assetName ? (
              <p>
                <span className="text-ink-soft">נכס: </span>
                <Link href={assetPath(orgId, call.asset_id)} className="text-accent-strong hover:underline">
                  {call.assetName}
                </Link>
              </p>
            ) : null}
            {call.ticket_id ? (
              <p>
                <Link href={ticketPath(orgId, call.ticket_id)} className="text-accent-strong hover:underline">
                  הפנייה שממנה נפתחה
                </Link>
              </p>
            ) : null}
            {mayWrite && !isTechnician ? (
              <div className="pt-2">
                <ServiceCallDeleteButton orgId={orgId} callId={call.id} />
              </div>
            ) : null}
          </CardBody>
        </Card>
      </div>
    </>
  );
}
