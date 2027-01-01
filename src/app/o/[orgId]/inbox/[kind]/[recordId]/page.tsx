import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ContactActions } from "@/components/contact-actions";
import { aiDraftDefaults } from "@/features/ai/queries";
import { isDoNotCall } from "@/features/do-not-call/queries";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ChatIcon } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/page-header";
import { QuickNote } from "@/features/activities/components/quick-note";
import { preferredContactChannel } from "@/features/contacts/preferences";
import { ConversationStateForm } from "@/features/inbox/components/conversation-state-form";
import { isConversationKind } from "@/features/inbox/model";
import { inboxPath } from "@/features/inbox/paths";
import { assignableMembers, conversationMessages, getConversation } from "@/features/inbox/queries";
import { emailEntryText, messageEntryLabel, messageEntryText, siteChatEntryText, whatsappEntryText, whatsappLocationUrl } from "@/features/messaging/timeline-entry";
import { SendEmailButton } from "@/features/record-email/components/send-email-button";
import { SendSmsButton } from "@/features/record-sms/components/send-sms-button";
import { SendWhatsAppButton } from "@/features/record-whatsapp/components/send-whatsapp-button";
import { logRecordView } from "@/features/record-views/log-server";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { recordTemplateValues } from "@/features/whatsapp/templates";
import { cn } from "@/lib/cn";
import { formatDateTime } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";

export const metadata: Metadata = { title: "שיחה" };

type Props = { params: Promise<{ orgId: string; kind: string; recordId: string }> };

const linkClass = "font-medium text-accent-strong underline-offset-4 hover:underline";

/**
 * MSG-07: one conversation: the record's messages in every channel (oldest first, the newest 100), its status and
 * assignee, an internal note (a private note on the record) and the replies the record card already offers: WhatsApp with
 * its templates (the ready replies), the WhatsApp Cloud send, and the email and SMS sends with their templates. Everything with the user's session.
 */
export default async function ConversationPage({ params }: Props) {
  const { orgId, kind, recordId } = await params;
  if (!isConversationKind(kind) || !isUuid(recordId)) notFound();
  const [context, terms, found] = await Promise.all([getOrgContext(orgId), getOrgTerms(orgId), getConversation(orgId, kind, recordId)]);
  if (!found) notFound();
  const { record, state } = found;
  const [{ messages, more }, members, , aiDraftOn, doNotCall] = await Promise.all([
    conversationMessages(orgId, kind, recordId),
    context.canWrite && state ? assignableMembers(orgId) : Promise.resolve([]),
    // PRV-05: a view of the record's messages (logged only in sensitive information mode)
    logRecordView(orgId, kind, recordId),
    // AI-04 / AIX-05: the WhatsApp window's AI drafts (a reply to the customer's latest messages), while AI is on
    aiDraftDefaults(orgId),
    // CNS-12: the phone's "אל תתקשר" mark
    record.phoneE164 ? isDoNotCall(orgId, kind, recordId) : Promise.resolve(false),
  ]);
  // read once per request on the server
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  const recordHref = kind === "lead" ? paths.lead(orgId, recordId) : paths.contact(orgId, recordId);
  const subject = { kind, id: recordId } as const;

  return (
    <>
      <PageHeader
        title={record.name}
        description={kind === "lead" ? terms.lead.singular : terms.contact.singular}
        back={{ href: inboxPath(orgId), label: "שיחות" }}
        actions={
          context.canWrite ? (
            <>
              <Suspense fallback={null}>
                <SendEmailButton
                  orgId={orgId}
                  kind={kind}
                  recordId={recordId}
                  userName={context.user.displayName}
                  businessName={context.org.name}
                  timeZone={context.org.timeZone}
                  canManageTemplates={isAdminRole(context.role)}
                />
              </Suspense>
              <Suspense fallback={null}>
                <SendSmsButton
                  orgId={orgId}
                  kind={kind}
                  recordId={recordId}
                  userName={context.user.displayName}
                  businessName={context.org.name}
                  timeZone={context.org.timeZone}
                  canManageTemplates={isAdminRole(context.role)}
                />
              </Suspense>
              {/* WA-03 outbound: a WhatsApp message from the business's number, as the record pages offer it */}
              <Suspense fallback={null}>
                <SendWhatsAppButton orgId={orgId} kind={kind} recordId={recordId} timeZone={context.org.timeZone} />
              </Suspense>
            </>
          ) : null
        }
      />
      <div className="mb-5">
        <ContactActions
          phone={record.phone}
          phoneE164={record.phoneE164}
          email={record.email}
          callLog={context.canWrite ? { orgId, subject, name: record.name } : undefined}
          whatsappLog={
            context.canWrite
              ? {
                  orgId,
                  subject,
                  name: record.name,
                  values: recordTemplateValues({ firstName: record.firstName, fullName: record.fullName, gender: record.gender }, context),
                  ai: aiDraftOn ? { kind, recordId, tone: aiDraftOn.tone } : undefined,
                }
              : undefined
          }
          preferred={preferredContactChannel(record.preferredChannel)}
          doNotCall={doNotCall}
        />
        <p className="mt-2 text-sm">
          <Link href={recordHref} className={linkClass}>
            {kind === "lead" ? `לכרטיס ${terms.lead.theSingular}` : `לכרטיס ${terms.contact.theSingular}`}
          </Link>
        </p>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-labelledby="messages-title" className="rounded-lg border border-line bg-surface">
          <h2 id="messages-title" className="border-b border-line px-4 py-3 text-md font-semibold sm:px-5">
            הודעות
          </h2>
          {messages.length === 0 ? (
            <EmptyState icon={<ChatIcon />} compact title="אין הודעות" description="ההודעות שנשלחות ומתקבלות יופיעו כאן." />
          ) : (
            <ol className="space-y-3 px-4 py-4 sm:px-5">
              {more ? <li className="text-center text-sm text-ink-soft">מוצגות 100 ההודעות האחרונות.</li> : null}
              {messages.map((m) => {
                const input = { channel: m.channel, direction: m.direction, status: m.status, provider: m.provider, provider_error_code: m.providerErrorCode, sent_at: m.sentAt, template_code: m.templateCode };
                const text =
                  m.channel === "whatsapp"
                    ? whatsappEntryText(input, m.whatsapp ?? undefined, now)
                    : m.channel === "email" && m.email
                      ? emailEntryText(input, m.email, now)
                      : m.channel === "site"
                        ? siteChatEntryText(input, m.siteText ?? undefined, now)
                        : messageEntryText(input, now);
                const inbound = m.direction === "inbound";
                return (
                  <li key={m.id} className={cn("flex", inbound ? "justify-start" : "justify-end")}>
                    <div className={cn("max-w-[85%] rounded-lg border px-3 py-2", inbound ? "border-line bg-canvas" : "border-accent-soft bg-accent-soft")}>
                      <p className="text-caption text-ink-soft">
                        {messageEntryLabel(input)} · {formatDateTime(m.occurredAt)}
                      </p>
                      {/* the customer's own words: plain text, never Markdown */}
                      <p dir="auto" className="mt-1 text-md break-words whitespace-pre-wrap text-ink">
                        {text}
                      </p>
                      {/* WA-05: the kept file opens through the record files' route (its own read rule); a location by its point */}
                      {m.whatsapp?.mediaState === "stored" && m.whatsapp.mediaFileId ? (
                        <p className="mt-1 text-sm">
                          <a href={paths.file(orgId, m.whatsapp.mediaFileId)} className={linkClass}>
                            פתיחת הקובץ
                          </a>
                        </p>
                      ) : null}
                      {m.whatsapp?.type === "location" && whatsappLocationUrl(m.whatsapp) ? (
                        <p className="mt-1 text-sm">
                          <a href={whatsappLocationUrl(m.whatsapp) ?? undefined} target="_blank" rel="noopener noreferrer" className={linkClass}>
                            פתיחה במפה
                            <span className="sr-only"> (נפתח בחלון חדש)</span>
                          </a>
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <div className="space-y-5">
          {state ? (
            <Card aria-labelledby="state-title">
              <CardHeader id="state-title" title="מצב השיחה" />
              <CardBody>
                {context.canWrite ? (
                  <ConversationStateForm
                    orgId={orgId}
                    kind={kind}
                    recordId={recordId}
                    stateId={state.id}
                    status={state.status}
                    assignedTo={state.assignedTo}
                    members={members}
                  />
                ) : (
                  <p className="text-md text-ink-soft">אפשר לצפות בשיחה בלבד.</p>
                )}
              </CardBody>
            </Card>
          ) : null}
          {context.canWrite ? (
            <Card aria-labelledby="note-title">
              <CardHeader id="note-title" title="הערה לצוות" />
              <CardBody>
                <QuickNote orgId={orgId} subject={subject} internal />
              </CardBody>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
