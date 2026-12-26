import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { logRecordView } from "@/features/record-views/log-server";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";
import { CannedRepliesPanel } from "@/features/tickets/components/canned-replies-panel";
import { TicketStatusButtons } from "@/features/tickets/components/ticket-controls";
import { TicketForm } from "@/features/tickets/components/ticket-form";
import { dueState, DUE_STATE_LABELS, TICKET_CHANNEL_LABELS, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from "@/features/tickets/model";
import { ticketsPath } from "@/features/tickets/paths";
import { getTicket, getTicketPeople, listCannedReplies, listTicketCategories } from "@/features/tickets/queries";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "פנייה" };

type Props = { params: Promise<{ orgId: string; ticketId: string }> };

function TargetLine({ label, due, doneAt }: { label: string; due: string | null; doneAt: string | null }) {
  const state = dueState(due, doneAt);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="flex flex-wrap items-center gap-2">
        {due ? <span>{`עד ${formatDateTime(due)}`}</span> : <span>בלי יעד</span>}
        {state !== "none" ? <Badge tone={state === "met" ? "success" : state === "due" ? "neutral" : "danger"}>{DUE_STATE_LABELS[state]}</Badge> : null}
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
  const [categories, people, replies] = await Promise.all([
    listTicketCategories(orgId),
    getTicketPeople(orgId),
    listCannedReplies(orgId),
    // PRV-05 (review LOW 6): the ticket shows its contact's name and phone, so it is a view of the contact (logged only
    // in sensitive information mode)
    ticket.contact_id ? logRecordView(orgId, "contact", ticket.contact_id) : Promise.resolve(),
  ]);
  // review LOW 4: without the plan key a ticket is read-only on this screen
  const editable = context.canWrite && access.inPlan;
  const canDelete = editable && (context.role === "owner" || context.role === "admin" || context.role === "manager");

  return (
    <>
      <PageHeader
        title={`#${ticket.number} ${ticket.subject}`}
        description={`${TICKET_STATUS_LABELS[ticket.status]} · עדיפות ${TICKET_PRIORITY_LABELS[ticket.priority]} · ${TICKET_CHANNEL_LABELS[ticket.channel]} · נפתחה ${formatDateTime(ticket.created_at)}`}
        back={{ href: ticketsPath(orgId), label: "פניות שירות" }}
      />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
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
          <Card aria-labelledby="ticket-targets-title">
            <CardHeader id="ticket-targets-title" title="יעדי זמן" />
            <CardBody>
              <dl className="space-y-2 text-sm">
                <TargetLine label="מענה ראשון" due={ticket.response_due_at} doneAt={ticket.first_response_at} />
                <TargetLine label="פתרון" due={ticket.resolve_due_at} doneAt={ticket.resolved_at} />
              </dl>
              <p className="mt-3 text-sm text-ink-soft">היעדים נספרים בשעות העבודה של העסק. מענה ראשון נרשם כשהפנייה יוצאת מ&quot;חדשה&quot;.</p>
            </CardBody>
          </Card>
          <Card aria-labelledby="ticket-replies-title">
            <CardHeader id="ticket-replies-title" title="תגובות מוכנות" />
            <CardBody>
              <CannedRepliesPanel replies={replies.filter((r) => r.isActive)} phoneE164={ticket.contactPhone} />
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
