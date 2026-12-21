import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { BoltIcon } from "@/components/ui/icons";
import { Table, Td, Th, Tr } from "@/components/ui/table";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { NewWebhookForm } from "@/features/webhooks/components/new-webhook-form";
import { WebhookActions } from "@/features/webhooks/components/webhook-actions";
import {
  DELIVERY_STATUS_LABELS,
  deliveryErrorText,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_LOG_DAYS,
  WEBHOOK_MAX_TRIES,
  WEBHOOK_SOURCE_LABELS,
  webhookDropLines,
  WEBHOOKS_MAX,
  type Webhook,
  type WebhookDelivery,
} from "@/features/webhooks/model";
import { getWebhookDropSummary, listWebhookDeliveries, listWebhooks } from "@/features/webhooks/queries";
import { formatDateTime } from "@/lib/format";

export const metadata: Metadata = { title: "Webhooks" };

type Props = { params: Promise<{ orgId: string }> };

function stateBadge(webhook: Webhook) {
  if (webhook.isActive) return webhook.failingSince ? <Badge tone="warning">פעיל, נכשל לאחרונה</Badge> : <Badge tone="success">פעיל</Badge>;
  if (webhook.disabledReason === "failing") return <Badge tone="danger">כובה אחרי 24 שעות של כישלונות</Badge>;
  return <Badge tone="neutral">כבוי</Badge>;
}

function deliveryBadge(delivery: WebhookDelivery) {
  const tone = delivery.status === "delivered" ? "success" : delivery.status === "failed" ? "danger" : delivery.status === "queued" ? "warning" : "neutral";
  return <Badge tone={tone}>{DELIVERY_STATUS_LABELS[delivery.status]}</Badge>;
}

function deliveryDetail(delivery: WebhookDelivery): string {
  const parts: string[] = [];
  if (delivery.lastStatusCode) parts.push(`קוד ${delivery.lastStatusCode}`);
  const error = deliveryErrorText(delivery.lastErrorCode);
  if (error) parts.push(error);
  if (delivery.status === "queued" && delivery.nextAttemptAt) parts.push(`ניסיון הבא: ${formatDateTime(delivery.nextAttemptAt)}`);
  return parts.join(" · ");
}

/**
 * API-04 (owner (636) א): the business's outgoing webhooks, for owners and admins. Every event is signed with the
 * destination's own secret (shown once), sent to a public https address only, tried again up to 5 times over about 24
 * hours, and a destination that keeps failing for 24 hours is switched off with a notice. The log holds ids and codes only.
 */
export default async function WebhooksPage({ params }: Props) {
  const { orgId } = await params;
  const [context, inPlan] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "api_access")]);
  const admin = context.role === "owner" || context.role === "admin";
  if (!admin) {
    return (
      <Card>
        <EmptyState title="את ה-webhooks מנהלים בעלי העסק ומנהלי מערכת" icon={<BoltIcon />} compact />
      </Card>
    );
  }
  const [webhooks, deliveries, drops] = await Promise.all([listWebhooks(orgId), listWebhookDeliveries(orgId), getWebhookDropSummary(orgId)]);
  const dropLines = webhookDropLines(drops);
  const canWrite = context.canWrite && inPlan;
  const names = new Map(webhooks.map((webhook) => [webhook.id, webhook.name]));

  return (
    <div className="space-y-4">
      <Card aria-labelledby="webhooks-title">
        <CardHeader id="webhooks-title" title="Webhooks" />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>
            webhook שולח הודעה קצרה לכתובת של מערכת אחרת בכל פעם שקורה משהו במערכת: ליד חדש, עסקה שנסגרה וכדומה. ההודעה כוללת רק את סוג
            האירוע ואת מזהה הרשומה; את הפרטים המערכת השנייה קוראת דרך ה-API עם מפתח משלה.
          </p>
          <p>
            כל הודעה חתומה בסוד של הכתובת בכותרת <span dir="ltr" className="font-mono">X-Mexuz-Signature</span> (HMAC-SHA256 על
            הזמן והגוף). אם הכתובת לא עונה, ננסה שוב עד {WEBHOOK_MAX_TRIES - 1} פעמים במשך כ-24 שעות. כתובת שנכשלת 24 שעות ברציפות
            מכובה, ובעלי העסק ומנהלי המערכת מקבלים הודעה.
          </p>
          {!inPlan ? <p className="text-ink">Webhooks כלולים מחבילת Pro. בלי החבילה אפשר רק לכבות ולמחוק כתובות קיימות.</p> : null}
          <p>{`כתובות: ${webhooks.length} מתוך ${WEBHOOKS_MAX}.`}</p>
        </CardBody>
      </Card>

      {dropLines.length > 0 ? (
        <Card aria-labelledby="webhook-drops-title">
          <CardHeader id="webhook-drops-title" title="אירועים שלא נשלחו" />
          <CardBody className="space-y-2 text-md">
            {dropLines.map((line) => (
              <p key={line} className="text-ink">
                {line}
              </p>
            ))}
            <p className="text-sm text-ink-soft">אירועים כאלה לא נשמרים ולא יישלחו גם אחר כך. הספירה בלבד, בלי פרטי האירועים.</p>
          </CardBody>
        </Card>
      ) : null}

      {canWrite && webhooks.length < WEBHOOKS_MAX ? (
        <Card aria-labelledby="new-webhook-title">
          <CardHeader id="new-webhook-title" title="כתובת חדשה" />
          <CardBody>
            <NewWebhookForm orgId={orgId} />
          </CardBody>
        </Card>
      ) : null}

      <Card>
        {webhooks.length === 0 ? (
          <EmptyState title="עוד אין כתובות" icon={<BoltIcon />} compact />
        ) : (
          <ul className="divide-y divide-line">
            {webhooks.map((webhook) => (
              <li key={webhook.id} className="space-y-2 px-4 py-3.5 sm:px-5">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <span className="break-words">{webhook.name}</span>
                  {stateBadge(webhook)}
                </p>
                <p className="break-all text-sm text-ink-soft" dir="ltr">
                  {webhook.url}
                </p>
                <p className="text-sm text-ink-soft">{webhook.events.map((event) => WEBHOOK_EVENT_LABELS[event]).join(" · ")}</p>
                <p className="text-sm text-ink-soft">
                  <span dir="ltr" className="font-mono">
                    {webhook.secretHint}…
                  </span>
                  {` · ${webhook.lastSuccessAt ? `נמסר לאחרונה: ${formatDateTime(webhook.lastSuccessAt)}` : "עוד לא נמסר"}`}
                  {webhook.lastFailureAt ? ` · נכשל לאחרונה: ${formatDateTime(webhook.lastFailureAt)}` : ""}
                </p>
                <WebhookActions orgId={orgId} webhook={webhook} canWrite={canWrite} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card aria-labelledby="webhook-log-title">
        <CardHeader id="webhook-log-title" title="יומן משלוחים" />
        <CardBody className="space-y-2">
          <p className="text-sm text-ink-soft">
            100 המשלוחים האחרונים, נשמרים {WEBHOOK_LOG_DAYS} יום. היומן לא שומר את תוכן ההודעות ואת התשובות.
          </p>
          {deliveries.length === 0 ? (
            <EmptyState title="עוד לא נשלחו אירועים" compact />
          ) : (
            <Table caption="יומן משלוחים" hideCaption>
              <thead>
                <Tr>
                  <Th>זמן</Th>
                  <Th>כתובת</Th>
                  <Th>אירוע</Th>
                  <Th>מצב</Th>
                  <Th>ניסיונות</Th>
                  <Th>פרטים</Th>
                </Tr>
              </thead>
              <tbody>
                {deliveries.map((delivery) => (
                  <Tr key={delivery.id}>
                    <Td className="whitespace-nowrap">{formatDateTime(delivery.createdAt)}</Td>
                    <Td>{names.get(delivery.webhookId) ?? ""}</Td>
                    <Td>
                      {WEBHOOK_EVENT_LABELS[delivery.eventType]}
                      {delivery.source ? <span className="block text-sm text-ink-soft">{`מקור: ${WEBHOOK_SOURCE_LABELS[delivery.source]}`}</span> : null}
                    </Td>
                    <Td>{deliveryBadge(delivery)}</Td>
                    <Td>{delivery.attempts}</Td>
                    <Td className="text-sm text-ink-soft">{deliveryDetail(delivery)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
