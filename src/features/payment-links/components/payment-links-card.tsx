import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { agorotInput } from "@/features/deals/recurring";
import type { ScheduleStep } from "@/features/quotes/schedule";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, formatMoney, zoneDate } from "@/lib/format";

import { getPaymentLinkRecipient, getPaymentLinksAccess, listPaymentLinks } from "../queries";
import { addDays, PAYMENT_LINK_DAYS_DEFAULT, PAYMENT_LINK_DAYS_MAX, PAYMENT_LINK_STATUS_LABELS, type PaymentLinkSource, type PaymentLinkStatus } from "../schema";
import { schedulePicks } from "../schedule-picks";
import { sendablePayUrl } from "../share";
import { CancelPaymentLinkButton, CreatePaymentLinkButton } from "./payment-link-forms";
import { PaymentLinkShare } from "./payment-link-share";

const STATUS_TONES: Record<PaymentLinkStatus, BadgeTone> = {
  pending: "accent",
  paid: "success",
  failed: "danger",
  expired: "neutral",
  cancelled: "warning",
};

type Props = {
  orgId: string;
  source: PaymentLinkSource;
  // the source's total with VAT (a quote or an order), or null for a free amount; the database caps the pending links of a
  // source together at it (a document's cap is its balance, judged by the database only)
  totalAgorot: number | null;
  // "ההצעה", "ההזמנה": what the total belongs to, for the hint
  totalOf?: string;
  // false when the source is not open for payment now (a draft, a cancelled order, an expired quote): only the list shows
  canOpen: boolean;
  // QUO-19: the quote's or order's payment schedule (GAP-09, ORD-04); its steps are offered as amounts for a deposit
  schedule?: readonly ScheduleStep[];
};

/**
 * LNK-02: "קישורי תשלום" on a quote, an order or a contact: the links made for it, their amount, instalments, last day and
 * state, and "קישור תשלום" for whoever records payments (PAY-06). Hidden while there is no payment provider (owner (270)
 * (1) א: only the fake exists, never on the live site) or the plan lacks `payments` / `payment_links`. The payer pays on the
 * provider's page (LNK-03); with the fake provider there is no page, and the card says so.
 */
export async function PaymentLinksCard({ orgId, source, totalAgorot, totalOf = "המסמך", canOpen, schedule = [] }: Props) {
  const access = await getPaymentLinksAccess(orgId);
  if (!access.provider || !access.inPlan) return null;
  const [links, context] = await Promise.all([listPaymentLinks(orgId, source), getOrgContext(orgId)]);
  const showCreate = access.canCreate && canOpen;
  if (links.length === 0 && !showCreate) return null;
  const today = zoneDate(new Date(), context.org.timeZone);
  // LNK-06: whom a pending link's page goes to by WhatsApp, read only when there is one to send and the person writes here
  const sendable = context.canWrite && links.some((l) => l.status === "pending" && sendablePayUrl(l.hostedUrl));
  const recipient = sendable ? await getPaymentLinkRecipient(orgId, source) : null;
  const titleId = `payment-links-${source.id}`;
  // what the source's pending and paid links already ask for (the database caps them together at the total): the next link
  // may ask at most the rest
  const asked = links.filter((l) => l.status === "pending" || l.status === "paid").reduce((sum, l) => sum + l.amountAgorot, 0);
  const rest = totalAgorot === null ? null : Math.max(totalAgorot - asked, 0);
  const picked = totalAgorot === null || rest === null ? null : schedulePicks(totalAgorot, schedule, asked, rest);
  const amountHint =
    totalAgorot === null
      ? "סכום חופשי, כולל מע״מ."
      : asked > 0
        ? `הסכום של ${totalOf} כולל מע״מ: ${formatMoney(totalAgorot)}. קישורים שנוצרו כבר מבקשים ${formatMoney(asked)}, אז אפשר עד ${formatMoney(rest ?? 0)}.`
        : `הסכום של ${totalOf} כולל מע״מ: ${formatMoney(totalAgorot)}. אפשר גם מקדמה או חלק מהסכום.`;
  return (
    <Card aria-labelledby={titleId}>
      <CardHeader
        id={titleId}
        title="קישורי תשלום"
        action={
          showCreate ? (
            <CreatePaymentLinkButton
              orgId={orgId}
              source={source}
              defaultAmount={picked?.defaultAgorot ? agorotInput(picked.defaultAgorot) : ""}
              picks={(picked?.picks ?? []).map((p) => ({ key: p.key, label: `${p.label}: ${formatMoney(p.amountAgorot)}`, value: agorotInput(p.amountAgorot) }))}
              defaultLastDay={addDays(today, PAYMENT_LINK_DAYS_DEFAULT)}
              today={today}
              lastDayMax={addDays(today, PAYMENT_LINK_DAYS_MAX)}
              amountHint={amountHint}
            />
          ) : null
        }
      />
      <CardBody>
        {access.provider === "fake" ? (
          <p className="mb-3 text-sm text-ink-soft" role="note">
            ספק סליקה לדוגמה: הקישורים כאן לבדיקה בלבד, אין דף תשלום ולא נגבה כסף.
          </p>
        ) : null}
        {links.length === 0 ? (
          <p className="text-sm text-ink-soft">עוד לא נוצרו קישורי תשלום.</p>
        ) : (
          <ul className="divide-y divide-line">
            {links.map((link) => {
              const label = formatMoney(link.amountAgorot);
              return (
                <li key={link.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium">
                      <bdi>{label}</bdi>
                      {link.maxInstallments > 1 ? <span className="text-sm text-ink-soft"> · עד {link.maxInstallments} תשלומים</span> : null}
                    </p>
                    <p className="text-sm text-ink-soft">
                      עד {formatDate(link.expiresOn)}
                      {link.title ? <> · <bdi>{link.title}</bdi></> : null}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={STATUS_TONES[link.status]}>{PAYMENT_LINK_STATUS_LABELS[link.status]}</Badge>
                    {link.status === "pending" && link.failedAt ? <Badge tone="warning">ניסיון תשלום נכשל</Badge> : null}
                    {link.status === "pending" && link.hostedUrl ? (
                      <a href={link.hostedUrl} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-accent-strong underline-offset-4 hover:underline">
                        לדף התשלום
                        <span className="sr-only"> (נפתח בחלון חדש)</span>
                      </a>
                    ) : null}
                    {link.status === "pending" && recipient && sendablePayUrl(link.hostedUrl) ? (
                      <PaymentLinkShare orgId={orgId} url={sendablePayUrl(link.hostedUrl)!} amountText={label} businessName={context.org.name} recipient={recipient} />
                    ) : null}
                    {link.status === "pending" && access.canCreate ? <CancelPaymentLinkButton orgId={orgId} source={source} linkId={link.id} label={label} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}
