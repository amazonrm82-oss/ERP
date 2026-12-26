import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";
import { CannedRepliesSettings } from "@/features/tickets/components/canned-replies-settings";
import { TicketCategories } from "@/features/tickets/components/ticket-categories";
import { TicketTargets } from "@/features/tickets/components/ticket-targets";
import { listCannedReplies, listTicketCategories, listTicketTargets } from "@/features/tickets/queries";

export const metadata: Metadata = { title: "פניות שירות" };

type Props = { params: Promise<{ orgId: string }> };

// TKT-01 .. TKT-04: the categories, the time targets per priority and the canned replies. Owners and admins change them
// (RLS decides); everyone else reads them.
export default async function TicketSettingsPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const [access, categories, targets, replies] = await Promise.all([
    getTicketsAccess(orgId),
    listTicketCategories(orgId),
    listTicketTargets(orgId),
    listCannedReplies(orgId),
  ]);
  const editable = isAdminRole(context.role) && context.canWrite;
  return (
    <div className="space-y-5">
      {!access.inPlan ? (
        <p className="text-sm text-ink-soft">פניות שירות לא כלולות בחבילה של העסק. אפשר להכין כאן את ההגדרות מראש.</p>
      ) : !access.on ? (
        <p className="text-sm text-ink-soft">מודול פניות השירות כבוי. מפעילים אותו בהגדרות המודולים.</p>
      ) : null}
      <Card aria-labelledby="ticket-categories-title">
        <CardHeader id="ticket-categories-title" title="קטגוריות" />
        <CardBody>
          <TicketCategories orgId={orgId} categories={categories} editable={editable} />
        </CardBody>
      </Card>
      <Card aria-labelledby="ticket-targets-title">
        <CardHeader id="ticket-targets-title" title="יעדי זמן לפי עדיפות" />
        <CardBody className="space-y-2">
          <p className="text-sm text-ink-soft">
            הזמנים נספרים בשעות העבודה של העסק, בלי ימי מנוחה וחגים. פנייה שחרגה מהיעד נשלחת כהתראה למנהלי הצוות שלה, ואם אין צוות, לבעלים ולמנהלי המערכת.
          </p>
          <TicketTargets orgId={orgId} targets={targets} editable={editable} />
        </CardBody>
      </Card>
      <Card aria-labelledby="ticket-replies-title">
        <CardHeader id="ticket-replies-title" title="תגובות מוכנות" />
        <CardBody>
          <CannedRepliesSettings orgId={orgId} replies={replies} editable={editable} />
        </CardBody>
      </Card>
    </div>
  );
}
