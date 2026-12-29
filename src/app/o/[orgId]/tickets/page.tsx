import type { Metadata } from "next";
import Link from "next/link";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { Input, Label } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { getOrgContext } from "@/features/shell/queries";
import { getTicketsAccess } from "@/features/tickets/access";
import { dueState, DUE_STATE_LABELS, TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS, type DueState, type TicketPriority } from "@/features/tickets/model";
import { newTicketPath, ticketPath, ticketSettingsPath, ticketsPath } from "@/features/tickets/paths";
import { listTickets, TICKET_LIST_LIMIT, TICKET_SCOPE_LABELS, TICKET_SCOPES, type TicketListItem, type TicketScope } from "@/features/tickets/queries";
import { formatDateTime } from "@/lib/format";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "פניות שירות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const PRIORITY_TONE: Record<TicketPriority, BadgeTone> = { urgent: "danger", high: "warning", normal: "neutral", low: "neutral" };
const DUE_TONE: Record<DueState, BadgeTone> = { none: "neutral", met: "success", missed: "danger", late: "danger", due: "neutral", paused: "warning" };

/** The target that matters now: the first response until it came, then the resolution. */
function targetState(t: TicketListItem): DueState {
  if (t.status === "resolved" || t.status === "closed") return dueState(t.resolve_due_at, t.resolved_at);
  // owner (944) ב: a waiting ticket's clocks are stopped
  const now = new Date();
  if (!t.first_response_at) {
    const response = dueState(t.response_due_at, null, now, t.waiting_since);
    if (response === "late") return "late";
  }
  return dueState(t.resolve_due_at, null, now, t.waiting_since);
}

// TKT-01: the business's support tickets the user reads (RLS: the records' rule on owner and team).
export default async function TicketsPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, access] = await Promise.all([getOrgContext(orgId), getTicketsAccess(orgId)]);
  // review LOW 4: without the plan key the list stays readable and nothing new is opened
  const canOpen = context.canWrite && access.inPlan;
  const raw = firstParam(query.scope);
  const scope: TicketScope = (TICKET_SCOPES as readonly string[]).includes(raw) ? (raw as TicketScope) : "open";
  const q = firstParam(query.q);
  const { items, more } = await listTickets(orgId, context.user.id, scope, q);
  const trash = scope === "trash";
  const admin = context.role === "owner" || context.role === "admin";
  const href = (s: TicketScope) => `${ticketsPath(orgId)}?scope=${s}${q ? `&q=${encodeURIComponent(q)}` : ""}`;

  return (
    <>
      <PageHeader
        title="פניות שירות"
        description="פניות של לקוחות, עם עדיפות, אחראי ויעד זמן למענה ולפתרון."
        actions={
          <>
            {admin ? (
              <ButtonLink variant="secondary" href={ticketSettingsPath(orgId)}>
                הגדרות
              </ButtonLink>
            ) : null}
            {canOpen ? <ButtonLink href={newTicketPath(orgId)}>פנייה חדשה</ButtonLink> : null}
            <ScreenHelp orgId={orgId} screen="tickets" />
          </>
        }
      />
      <div className="space-y-5">
        <Tabs label="תצוגת פניות" items={TICKET_SCOPES.map((s) => ({ href: href(s), label: TICKET_SCOPE_LABELS[s], current: s === scope }))} />
        <form method="get" className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="scope" value={scope} />
          <div className="min-w-0 flex-1">
            <Label htmlFor="ticket-search">חיפוש בנושא</Label>
            <Input id="ticket-search" name="q" defaultValue={q} maxLength={100} autoComplete="off" />
          </div>
          <button type="submit" className="sr-only">
            חיפוש
          </button>
        </form>
        {items.length === 0 ? (
          <EmptyState
            kind={q ? "search" : "start"}
            title={q ? "לא נמצאו פניות" : trash ? "סל המחזור ריק" : "אין פניות להצגה"}
            description={trash ? "פנייה שנמחקה נשארת כאן 30 יום ואז נמחקת לגמרי." : canOpen ? "פנייה חדשה נפתחת מהכפתור \"פנייה חדשה\"." : undefined}
          />
        ) : (
          <Card>
            <Table caption="פניות שירות" hideCaption>
              <thead>
                <tr>
                  <Th>מספר</Th>
                  <Th>נושא</Th>
                  <Th>לקוח</Th>
                  <Th>סטטוס</Th>
                  <Th>עדיפות</Th>
                  <Th>יעד</Th>
                  <Th>אחראי</Th>
                  <Th>נפתחה</Th>
                </tr>
              </thead>
              <tbody>
                {items.map((t) => {
                  const state = targetState(t);
                  return (
                    <Tr key={t.id}>
                      <Td dir="ltr" className="text-start">
                        #{t.number}
                      </Td>
                      <Td>
                        <Link href={ticketPath(orgId, t.id)} className="font-medium text-accent underline-offset-4 hover:underline">
                          {t.subject}
                        </Link>
                        {t.categoryName ? <span className="block text-sm text-ink-soft">{t.categoryName}</span> : null}
                      </Td>
                      <Td>{t.customerName ?? ""}</Td>
                      <Td>{TICKET_STATUS_LABELS[t.status]}</Td>
                      <Td>
                        <Badge tone={PRIORITY_TONE[t.priority]}>{TICKET_PRIORITY_LABELS[t.priority]}</Badge>
                      </Td>
                      <Td>{state === "none" ? "" : <Badge tone={DUE_TONE[state]}>{DUE_STATE_LABELS[state]}</Badge>}</Td>
                      <Td>{t.ownerName ?? "בלי אחראי"}</Td>
                      <Td>{formatDateTime(t.created_at)}</Td>
                    </Tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
        )}
        {trash && items.length > 0 ? <p className="text-sm text-ink-soft">פנייה בסל המחזור נמחקת לגמרי 30 יום אחרי שהועברה אליו.</p> : null}
        {more ? <p className="text-sm text-ink-soft">{`מוצגות ${TICKET_LIST_LIMIT} הפניות האחרונות. חפשו לפי נושא כדי למצוא פנייה ישנה יותר.`}</p> : null}
      </div>
    </>
  );
}
