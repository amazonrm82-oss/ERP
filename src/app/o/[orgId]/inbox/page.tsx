import type { Metadata } from "next";
import { IntentLink } from "@/components/ui/intent-link";

import { Badge, type BadgeTone } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/feedback";
import { ChatIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { LinkSelect } from "@/components/ui/link-select";
import { Tabs } from "@/components/ui/tabs";
import {
  CHANNEL_LABELS,
  CONVERSATION_CHANNELS,
  CONVERSATION_STATUSES,
  CONVERSATION_STATUS_LABELS,
  assigneeText,
  channelsText,
  inboxHref,
  lastDirectionText,
  parseInboxFilters,
  type ConversationStatus,
} from "@/features/inbox/model";
import { conversationPath, inboxPath } from "@/features/inbox/paths";
import { listConversations } from "@/features/inbox/queries";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "שיחות" };

type Props = { params: Promise<{ orgId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const STATUS_TONE: Record<ConversationStatus, BadgeTone> = { open: "accent", waiting: "warning", closed: "neutral" };

/**
 * MSG-07: one inbox for every channel. A conversation is a lead or contact with messages; newest message first, read with
 * the user's session (RLS decides what is listed). Filters: mine, unassigned, status, channel.
 */
export default async function InboxPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const [context, terms] = await Promise.all([getOrgContext(orgId), getOrgTerms(orgId)]);
  const filters = parseInboxFilters(await searchParams);
  const base = inboxPath(orgId);
  const { items, hasMore, names } = await listConversations(orgId, context.user.id, filters);

  return (
    <>
      <PageHeader
        title="שיחות"
        description={`ההודעות של ${terms.lead.plural} ו${terms.contact.plural} בכל הערוצים, ההודעה החדשה ביותר למעלה.`}
      />
      {/* issue #30: one tab row (whose conversations); the status and the channel as two selects with the same choices */}
      <Tabs
        label="של מי השיחות"
        className="mb-3"
        items={[
          { href: inboxHref(base, filters, { who: "all" }), label: "הכול", current: filters.who === "all" },
          { href: inboxHref(base, filters, { who: "mine" }), label: "שלי", current: filters.who === "mine" },
          { href: inboxHref(base, filters, { who: "unassigned" }), label: "לא מוקצות", current: filters.who === "unassigned" },
        ]}
      />
      <div className="mb-5 flex flex-wrap gap-2">
        <LinkSelect
          label="מצב השיחה"
          items={[
            ...CONVERSATION_STATUSES.map((s) => ({
              href: inboxHref(base, filters, { status: s }),
              label: s === "open" ? "פתוחות" : s === "waiting" ? "ממתינות" : "סגורות",
              current: filters.status === s,
            })),
            { href: inboxHref(base, filters, { status: null }), label: "כל המצבים", current: filters.status === null },
          ]}
        />
        <LinkSelect
          label="ערוץ"
          items={[
            { href: inboxHref(base, filters, { channel: null }), label: "כל הערוצים", current: filters.channel === null },
            ...CONVERSATION_CHANNELS.map((c) => ({ href: inboxHref(base, filters, { channel: c }), label: CHANNEL_LABELS[c], current: filters.channel === c })),
          ]}
        />
      </div>
      {items.length === 0 ? (
        <div className="rounded-lg border border-line bg-surface">
          <EmptyState
            icon={<ChatIcon />}
            title={filters.page > 1 ? "אין עוד שיחות" : "אין שיחות כאן"}
            description="שיחה מופיעה כאן כשנשלחת או מתקבלת הודעה (WhatsApp, SMS או אימייל). אפשר לשנות את הסינון למעלה."
          />
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {items.map((item) => {
            const status = (CONVERSATION_STATUSES as readonly string[]).includes(item.status) ? (item.status as ConversationStatus) : "open";
            return (
              <li key={item.id} className="px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <IntentLink
                    href={conversationPath(orgId, item.kind, item.recordId)}
                    className="min-w-0 break-words font-medium underline-offset-4 hover:underline"
                  >
                    <bdi>{item.name}</bdi>
                  </IntentLink>
                  <Badge tone={STATUS_TONE[status]}>{CONVERSATION_STATUS_LABELS[status]}</Badge>
                  <span className="text-sm text-ink-soft">{item.kind === "lead" ? terms.lead.singular : terms.contact.singular}</span>
                </div>
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-sm text-ink-soft">
                  <span>{formatDateTime(item.lastMessageAt)}</span>
                  <span>{lastDirectionText(item.lastDirection)}</span>
                  {item.channels.length > 0 ? <span>{channelsText(item.channels)}</span> : null}
                  <span className={item.assignedTo === context.user.id ? "font-medium text-ink" : undefined}>
                    {assigneeText(item.assignedTo, context.user.id, names)}
                  </span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <Pagination page={filters.page} hasMore={hasMore} hrefFor={(page) => inboxHref(base, filters, { page })} />
    </>
  );
}
