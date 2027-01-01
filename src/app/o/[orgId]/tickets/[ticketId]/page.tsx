import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { logRecordView } from "@/features/record-views/log-server";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";
import { CannedRepliesPanel } from "@/features/tickets/components/canned-replies-panel";
import { BinnedTicketButtons, TicketStatusButtons } from "@/features/tickets/components/ticket-controls";
import { TicketReplies } from "@/features/tickets/components/ticket-replies";
import { RecordServiceCallsCard } from "@/features/field-service/components/record-service-calls-card";
import { TicketForm } from "@/features/tickets/components/ticket-form";
import { dueState, DUE_STATE_LABELS, TICKET_CHANNEL_LABELS, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from "@/features/tickets/model";
import { ticketsPath } from "@/features/tickets/paths";
import { getTicket, getTicketPeople, listCannedReplies, listTicketCategories, listTicketReplies } from "@/features/tickets/queries";
import { getTicketSurvey } from "@/features/ticket-survey/queries";
import { scoreText, surveyStateText } from "@/features/ticket-survey/staff";
import { OPENED_VIA_LABELS } from "@/features/tickets/auto-open";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "פנייה" };

type Props = { params: Promise<{ orgId: string; ticketId: string }> };

function TargetLine({ label, due, doneAt, waitingSince }: { label: string; due: string | null; doneAt: string | null; waitingSince: string | null }) {
  // owner (944) ב: while the ticket waits for the customer its clock is stopped
  const state = dueState(due, doneAt, new Date(), waitingSince);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="flex flex-wrap items-center gap-2">
        {due ? <span>{`עד ${formatDateTime(due)}`}</span> : <span>בלי יעד</span>}
        {state !== "none" ? <Badge tone={state === "met" ? "success" : state === "due" ? "neutral" : state === "paused" ? "warning" : "danger"}>{DUE_STATE_LABELS[state]}</Badge> : null}
      </dd>
    </div>
  );
}

// TKT-01: one ticket: its details (editable by whoever may edit it; RLS decides), the quick status moves, the targets
// (TKT-03) and the canned replies (TKT-04).
export default async function TicketPage({ params }: Props) {
  const { orgId, ticketId } = await params;
  const [context, access] = await Promise.all([getOrgContext(orgId), getTicketsAccess(orgId)]);
  const ticket = await getTicket(orgId, ticketId);
  if (!ticket) notFound();
  const [categories, people, replies, logged, , survey] = await Promise.all([
    listTicketCategories(orgId),
    getTicketPeople(orgId),
    listCannedReplies(orgId),
    listTicketReplies(orgId, ticketId),
    // PRV-05 (review LOW 6): the ticket shows its contact's name and phone, so it is a view of the contact (logged only
    // in sensitive information mode)
    ticket.contact_id ? logRecordView(orgId, "contact", ticket.contact_id) : Promise.resolve(),
    // TKT-05: the satisfaction survey sent when the ticket closed, and its answer
    getTicketSurvey(orgId, ticketId),
  ]);
  // review LOW 4: without the plan key a ticket is read-only on this screen
  const binned = ticket.deleted_at !== null;
  const mayChange = context.canWrite && access.inPlan;
  // owner (942) ב: nothing changes on a binned ticket but taking it out of the bin
  const editable = mayChange && !binned;
  const canDelete = mayChange && (context.role === "owner" || context.role === "admin" || context.role === "manager");
  const canPurge = mayChange && (context.role === "owner" || context.role === "admin");
  const memberName = new Map(people.members.map((m) => [m.id, m.name]));

  return (
    <>
      <PageHeader
        title={`#${ticket.number} ${ticket.subject}`}
        description={`${TICKET_STATUS_LABELS[ticket.status]} · עדיפות ${TICKET_PRIORITY_LABELS[ticket.priority]} · ${TICKET_CHANNEL_LABELS[ticket.channel]} · נפתחה ${formatDateTime(ticket.created_at)}`}
        back={{ href: ticketsPath(orgId), label: "פניות שירות" }}
      />
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-5">
          {binned ? (
            <Card>
              <CardBody>
                <div className="space-y-3">
                  <p className="text-sm text-ink">{`הפנייה בסל המחזור מאז ${formatDateTime(ticket.deleted_at as string)}. היא תימחק לגמרי 30 יום אחרי שהועברה אליו.`}</p>
                  <BinnedTicketButtons orgId={orgId} ticketId={ticket.id} canRestore={canDelete} canPurge={canPurge} />
                </div>
              </CardBody>
            </Card>
          ) : null}
          {editable ? (
            <Card>
              <CardBody>
                <TicketStatusButtons orgId={orgId} ticketId={ticket.id} status={ticket.status} canDelete={canDelete} />
              </CardBody>
            </Card>
          ) : null}
          <Card aria-labelledby="ticket-details-title">
            <CardHeader id="ticket-details-title" title="פרטי הפנייה" />
            <CardBody>
              {editable ? (
              <TicketForm
                  key={ticket.updated_at}
                  orgId={orgId}
                  ticketId={ticket.id}
                  initial={{
                    subject: ticket.subject,
                    description: ticket.description ?? "",
                    channel: ticket.channel,
                    priority: ticket.priority,
                    status: ticket.status,
                    category_id: ticket.category_id ?? "",
                    owner_id: ticket.owner_id ?? "",
                    team_id: ticket.team_id ?? "",
                    contact: ticket.contact_id ? { id: ticket.contact_id, label: ticket.contactName ?? "איש קשר" } : null,
                    company: ticket.company_id ? { id: ticket.company_id, label: ticket.companyName ?? "חברה" } : null,
                  }}
                  categories={categories}
                  members={people.members}
                  teams={people.teams}
                />
              ) : (
                <dl className="space-y-2 text-sm">
                  <div>
                    <dt className="text-ink-soft">לקוח</dt>
                    <dd>{[ticket.contactName, ticket.companyName].filter(Boolean).join(" · ") || "ללא"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">תיאור</dt>
                    <dd className="whitespace-pre-line">{ticket.description || "ללא"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">קטגוריה</dt>
                    <dd>{categories.find((c) => c.id === ticket.category_id)?.name ?? "ללא"}</dd>
                  </div>
                  <div>
                    <dt className="text-ink-soft">אחראי</dt>
                    <dd>{people.members.find((m) => m.id === ticket.owner_id)?.name ?? "ללא"}</dd>
                  </div>
                </dl>
              )}
            </CardBody>
          </Card>
        </div>
        <div className="space-y-5">
          {ticket.opened_via !== "manual" || ticket.leadName ? (
            <Card>
              <CardBody className="space-y-1 text-sm">
                {/* TKT-02: an automatic ticket says where it came from, and the lead it belongs to */}
                <p>{OPENED_VIA_LABELS[ticket.opened_via] ?? OPENED_VIA_LABELS.manual}</p>
                {ticket.leadName ? <p className="text-ink-soft">{`ליד: ${ticket.leadName}`}</p> : null}
              </CardBody>
            </Card>
          ) : null}
          {survey.status && survey.status.state !== "none" ? (
            <Card aria-labelledby="ticket-survey-title">
              <CardHeader id="ticket-survey-title" title="סקר שביעות רצון" />
              <CardBody className="space-y-2 text-sm">
                {survey.result ? (
                  <>
                    <p className="text-md font-medium">{scoreText(survey.result.score)}</p>
                    <p className="text-ink-soft">{`נענה ${formatDateTime(survey.result.respondedAt)}`}</p>
                    {survey.result.commentErased ? (
                      <p className="text-ink-soft">ההערה נמחקה (מחיקת פרטיות).</p>
                    ) : survey.result.comment ? (
                      <p className="whitespace-pre-line">{survey.result.comment}</p>
                    ) : null}
                  </>
                ) : (
                  <p>{surveyStateText(survey.status)}</p>
                )}
              </CardBody>
            </Card>
          ) : null}
          <Card aria-labelledby="ticket-targets-title">
            <CardHeader id="ticket-targets-title" title="יעדי זמן" />
            <CardBody>
              <dl className="space-y-2 text-sm">
                <TargetLine label="מענה ראשון" due={ticket.response_due_at} doneAt={ticket.first_response_at} waitingSince={ticket.waiting_since} />
                <TargetLine label="פתרון" due={ticket.resolve_due_at} doneAt={ticket.resolved_at} waitingSince={ticket.waiting_since} />
              </dl>
              <p className="mt-3 text-sm text-ink-soft">
                היעדים נספרים בשעות העבודה של העסק. מענה ראשון נרשם כשרושמים תשובה ללקוח. בזמן שהפנייה ממתינה ללקוח השעון עצור.
              </p>
            </CardBody>
          </Card>
          <Card aria-labelledby="ticket-log-title">
            <CardHeader id="ticket-log-title" title="תשובות ללקוח" />
            <CardBody>
              <TicketReplies
                orgId={orgId}
                ticketId={ticket.id}
                editable={editable}
                replies={logged.map((r) => ({
                  id: r.id,
                  channel: r.channel,
                  body: r.body,
                  byName: r.createdBy ? (memberName.get(r.createdBy) ?? null) : null,
                  at: formatDateTime(r.createdAt),
                }))}
              />
            </CardBody>
          </Card>
          <Card aria-labelledby="ticket-replies-title">
            <CardHeader id="ticket-replies-title" title="תגובות מוכנות" />
            <CardBody>
              <CannedRepliesPanel orgId={orgId} ticketId={ticket.id} replies={replies.filter((r) => r.isActive)} phoneE164={ticket.contactPhone} canLog={editable} />
            </CardBody>
          </Card>
          {/* FSM-02: the service calls opened from this ticket, and "פתיחת קריאת שירות" */}
          <RecordServiceCallsCard orgId={orgId} subject={{ kind: "ticket", id: ticket.id }} canCreate={editable} timeZone={context.org.timeZone} />
        </div>
      </div>
    </>
  );
}
