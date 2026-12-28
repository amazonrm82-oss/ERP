import type { Metadata } from "next";

import { EmptyState, FormError } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs } from "@/components/ui/tabs";
import { getCollectionAccess } from "@/features/collection/queries";
import { agorotInput } from "@/features/deals/recurring";
import type { DebtCollectTarget } from "@/features/money-waiting/components/debt-collect";
import { debtContact, MoneyView, ROWS_SHOWN, type MoneyRecordRow } from "@/features/money-waiting/components/money-view";
import { RowActions } from "@/features/money-waiting/components/row-actions";
import { getMoneyWaiting, getRowActionSetup, type MoneyWaiting } from "@/features/money-waiting/queries";
import { rowActions, type CollectTools } from "@/features/money-waiting/row-actions";
import { getPaymentLinksAccess } from "@/features/payment-links/queries";
import { addDays, PAYMENT_LINK_DAYS_DEFAULT, PAYMENT_LINK_DAYS_MAX } from "@/features/payment-links/schema";
import { withReportShape } from "@/features/reports/schemas";
import { orgHasFeature } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { recordTemplateValues } from "@/features/whatsapp/templates";
import { formatMoney, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { firstParam } from "@/lib/search";

export const metadata: Metadata = { title: "כסף שמחכה" };

type Props = {
  params: Promise<{ orgId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * MNY-01: how much money the business can bring in by handling what is already in the system.
 * Every user counts only the records they may see (the report is security invoker); a rep starts
 * on their own records, others on everything they see.
 */
export default async function MoneyWaitingPage({ params, searchParams }: Props) {
  const { orgId } = await params;
  const query = await searchParams;
  const [context, withActions] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "money_waiting_actions")]);
  // owner (330) א: a plan without the screen's actions (the free plan) reads the numbers only; a row offers nothing
  const canAct = context.canWrite && withActions;
  const requested = firstParam(query.owner);
  const mine = requested === "me" || (requested !== "all" && context.role === "member");
  const money = await withReportShape(() => getMoneyWaiting(orgId, mine ? context.user.id : null));
  // MNY-02: what the rows' actions need (hints only; the database decides)
  // only the contacts of the rows the screen shows (each group shows its first ROWS_SHOWN)
  const shownContacts = (value: MoneyWaiting) => [
    ...value.deals.map((deal) => deal.contactId),
    ...(value.quotes ?? []).slice(0, ROWS_SHOWN).map((quote) => quote.contactId),
    ...(value.debts ?? []).slice(0, ROWS_SHOWN).map(debtContact),
    ...value.renewals.slice(0, ROWS_SHOWN).map((renewal) => renewal.contactId),
  ];
  const setup = money.ok && money.value ? await getRowActionSetup(orgId, canAct, shownContacts(money.value), money.value.leads.map((lead) => lead.id)) : null;
  // MNY-02 (wave 3): a debt row's reminder (COL-04's WhatsApp, the collection keys) and payment link (LNK-02); hints only
  const [collection, links] = canAct && (money.ok ? (money.value?.debts ?? []).length > 0 : false)
    ? await Promise.all([getCollectionAccess(orgId), getPaymentLinksAccess(orgId)])
    : [null, null];
  const collect: CollectTools = { reminder: Boolean(collection?.canOpen), link: Boolean(links?.canCreate) };
  const today = zoneDate(new Date(), context.org.timeZone);
  const debtTarget = (document: NonNullable<MoneyRecordRow["document"]>): DebtCollectTarget => ({
    documentId: document.id,
    title: document.title,
    balanceInput: agorotInput(document.balance),
    balanceText: formatMoney(document.balance),
    tools: collect,
    today,
    defaultLastDay: addDays(today, PAYMENT_LINK_DAYS_DEFAULT),
    lastDayMax: addDays(today, PAYMENT_LINK_DAYS_MAX),
    whatsapp: { orgId, userName: context.user.displayName, businessName: context.org.name },
  });
  const canReassign = (ownerId: string | null) => context.role !== "member" && canEditRecordHint(context, ownerId);

  return (
    <>
      <PageHeader
        title="כסף שמחכה"
        description={
          withActions
            ? "כמה כסף אפשר להכניס אם מטפלים במה שכבר נמצא במערכת. לכל שורה יש פעולה: משימה, הקצאה לנציג או WhatsApp, ולחוב גם תזכורת או קישור תשלום."
            : "כמה כסף אפשר להכניס אם מטפלים במה שכבר נמצא במערכת. בחבילה הנוכחית המסך לקריאה בלבד: את הפעולות עושים מדף הרשומה."
        }
        back={{ href: paths.reports(orgId), label: "דוחות" }}
      />
      <Tabs
        label="של מי הרשומות"
        className="mb-4"
        items={[
          { href: paths.moneyWaiting(orgId, "me"), label: "שלי", current: mine },
          { href: paths.moneyWaiting(orgId, "all"), label: "כל מה שאני רואה", current: !mine },
        ]}
      />
      {!money.ok ? (
        <FormError message={money.message} />
      ) : !money.value ? (
        <EmptyState title="אין נתונים להצגה" />
      ) : (
        <MoneyView
          orgId={orgId}
          money={money.value}
          owner={mine ? "me" : "all"}
          dealAction={(deal) => {
            const person = deal.contactId ? setup?.contacts.get(deal.contactId) : undefined;
            const target = {
              kind: "deal" as const,
              id: deal.id,
              name: deal.name,
              ownerId: deal.ownerId,
              phoneE164: person?.phoneE164 ?? null,
              values: recordTemplateValues({ firstName: person?.firstName, fullName: person?.fullName ?? null, gender: person?.gender }, context),
              personName: person?.fullName || deal.name,
            };
            const actions = rowActions({ kind: "deal", ownerId: deal.ownerId, phoneE164: target.phoneE164, canWrite: canAct, canReassign: canReassign(deal.ownerId) });
            return <RowActions orgId={orgId} target={target} actions={actions} owners={setup?.owners ?? []} />;
          }}
          recordAction={(row) => {
            const person = row.contactId ? setup?.contacts.get(row.contactId) : undefined;
            const target = {
              kind: row.kind,
              id: row.id,
              name: row.name,
              ownerId: row.ownerId,
              phoneE164: row.kind === "company" ? null : (person?.phoneE164 ?? null),
              values: recordTemplateValues({ firstName: person?.firstName, fullName: person?.fullName ?? null, gender: person?.gender }, context),
              personName: person?.fullName || row.name,
              debt: row.group === "debts" && row.document && (collect.reminder || collect.link) ? debtTarget(row.document) : undefined,
            };
            const actions = rowActions({
              kind: row.kind,
              ownerId: row.ownerId,
              phoneE164: target.phoneE164,
              canWrite: canAct,
              // a quote's owner is not its deal's owner: the deal is handed over from its own page
              canReassign: row.group !== "quotes" && canReassign(row.ownerId),
              reminder: row.group === "debts",
              collect: target.debt ? collect : undefined,
            });
            return <RowActions orgId={orgId} target={target} actions={actions} owners={setup?.owners ?? []} />;
          }}
          leadAction={(lead) => {
            const target = {
              kind: "lead" as const,
              id: lead.id,
              name: lead.name,
              ownerId: lead.ownerId,
              phoneE164: lead.phoneE164,
              values: recordTemplateValues({ fullName: lead.fullName, gender: setup?.leadGenders.get(lead.id) }, context),
              personName: lead.name,
            };
            const actions = rowActions({ kind: "lead", ownerId: lead.ownerId, phoneE164: lead.phoneE164, canWrite: canAct, canReassign: canReassign(lead.ownerId) });
            return <RowActions orgId={orgId} target={target} actions={actions} owners={setup?.owners ?? []} />;
          }}
        />
      )}
    </>
  );
}
