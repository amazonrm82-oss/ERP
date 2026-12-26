import type { Metadata } from "next";

import { Card, CardBody } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";
import { TicketForm } from "@/features/tickets/components/ticket-form";
import { ticketsPath } from "@/features/tickets/paths";
import { getTicketPeople, listTicketCategories } from "@/features/tickets/queries";

export const metadata: Metadata = { title: "פנייה חדשה" };

type Props = { params: Promise<{ orgId: string }> };

// TKT-02 part one: a ticket opened by hand (a form, an email, WhatsApp or a portal come later).
export default async function NewTicketPage({ params }: Props) {
  const { orgId } = await params;
  const [context, access] = await Promise.all([getOrgContext(orgId), getTicketsAccess(orgId)]);
  const [categories, people] = await Promise.all([listTicketCategories(orgId), getTicketPeople(orgId)]);
  return (
    <>
      <PageHeader title="פנייה חדשה" back={{ href: ticketsPath(orgId), label: "פניות שירות" }} />
      <Card>
        <CardBody>
          {context.canWrite && access.inPlan ? (
            <TicketForm
              orgId={orgId}
              ticketId={null}
              initial={{ subject: "", description: "", channel: "phone", priority: "normal", status: "new", category_id: "", owner_id: "", team_id: "", contact: null, company: null }}
              categories={categories}
              members={people.members}
              teams={people.teams}
            />
          ) : (
            <p className="text-ink-soft">{access.inPlan ? "אין לכם הרשאה לפתוח פנייה." : "פניות שירות לא כלולות בחבילה של העסק."}</p>
          )}
        </CardBody>
      </Card>
    </>
  );
}
