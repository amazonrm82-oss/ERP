import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { getOrgBranding } from "@/features/branding/queries";
import { QuoteDepositLinkForm } from "@/features/payment-links/components/quote-deposit-link-form";
import { getPaymentLinksAccess, getQuoteDepositLinkSetting } from "@/features/payment-links/queries";
import { QUOTE_DEPOSIT_ROLLOUT, rolloutOn } from "@/features/rollout/server";
import { quoteAcceptDealLabel } from "@/features/quotes/accept-deal";
import { QuoteAcceptDealForm } from "@/features/quotes/components/quote-accept-deal-form";
import { QuoteReminderForm } from "@/features/quote-message/components/quote-reminder-form";
import { getQuoteReminderSetting } from "@/features/quote-message/queries";
import { QuoteDesignForm } from "@/features/quotes/components/quote-design-form";
import { QuoteDocument } from "@/features/quotes/components/quote-document";
import { getSampleDocumentData } from "@/features/quotes/design-server";
import { getQuoteAcceptDeal } from "@/features/quotes/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { documentSettingsPath } from "@/features/tax/paths";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "עיצוב הצעת מחיר" };

type Props = { params: Promise<{ orgId: string }> };

const linkClass = "text-accent-strong underline-offset-4 hover:underline";

// QUO-05: how quotes look to customers. Everyone sees it; owners and admins change it.
export default async function QuoteDesignPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const [sample, branding, acceptDeal, reminders, linksAccess, depositLink, depositRollout] = await Promise.all([
    getSampleDocumentData(orgId, context.org.name),
    getOrgBranding(orgId),
    getQuoteAcceptDeal(orgId),
    getQuoteReminderSetting(orgId),
    getPaymentLinksAccess(orgId),
    getQuoteDepositLinkSetting(orgId),
    // ADM-06 (owner (619) ב): the automatic deposit link opens gradually, only for businesses the platform turned it on for
    rolloutOn(orgId, QUOTE_DEPOSIT_ROLLOUT),
  ]);
  const editable = isAdminRole(context.role) && context.canWrite;
  return (
    <div className="space-y-5">
      <p className="text-sm text-ink-soft">
        כך נראית הצעת מחיר אצל הלקוח, בהדפסה ובהמשך גם בקובץ ובקישור. הלוגו נקבע ב
        <Link href={paths.settingsBusiness(orgId)} className={linkClass}>
          פרטי העסק
        </Link>
        , והשם הרשום, המספר והכתובת ב
        <Link href={documentSettingsPath(orgId)} className={linkClass}>
          מע&quot;מ ופרטים למסמכים
        </Link>
        .
      </p>
      {editable ? (
        <Card aria-labelledby="quote-design-title">
          <CardHeader id="quote-design-title" title="עיצוב" />
          <CardBody>
            <QuoteDesignForm orgId={orgId} design={sample.design} brandColor={branding.color} />
          </CardBody>
        </Card>
      ) : (
        <p className="text-sm text-ink-soft">{isAdminRole(context.role) ? "העסק במצב קריאה בלבד, ולכן אי אפשר לשנות כרגע." : "רק בעלים ומנהלי מערכת יכולים לשנות את העיצוב."}</p>
      )}
      {/* QUO-13: what an accepted quote does to its deal */}
      <Card aria-labelledby="quote-accept-deal-title">
        <CardHeader id="quote-accept-deal-title" title="כשהלקוח מאשר" />
        <CardBody>
          {editable ? (
            <QuoteAcceptDealForm orgId={orgId} mode={acceptDeal} />
          ) : (
            <p className="text-sm">
              כשלקוח מאשר הצעה, בעסקה שלה: <span className="font-medium">{quoteAcceptDealLabel(acceptDeal)}</span>
            </p>
          )}
        </CardBody>
      </Card>
      {/* QUO-19 part two (owner (484) ב): a payment link for the schedule's first payment when the customer accepts; shown only
          while payment links are available here (a provider and the plan) and, ADM-06 (619) ב, while its rollout flag is on here */}
      {linksAccess.provider && linksAccess.inPlan && depositRollout ? (
        <Card aria-labelledby="quote-deposit-link-title">
          <CardHeader id="quote-deposit-link-title" title="מקדמה בקישור תשלום" />
          <CardBody>
            {editable ? (
              <QuoteDepositLinkForm orgId={orgId} on={depositLink} />
            ) : (
              <p className="text-sm">
                קישור תשלום אוטומטי למקדמה כשהלקוח מאשר: <span className="font-medium">{depositLink ? "פעיל" : "כבוי"}</span>
              </p>
            )}
          </CardBody>
        </Card>
      ) : null}
      {/* QUO-18 (381)-(384): automatic reminders to the customer, off until an owner or admin switches them on */}
      <Card aria-labelledby="quote-reminders-title">
        <CardHeader id="quote-reminders-title" title="תזכורות ללקוח" />
        <CardBody>
          {!reminders.inPlan ? (
            <p className="text-sm text-ink-soft">תזכורות אוטומטיות על הצעות מחיר זמינות מחבילת בסיס ומעלה.</p>
          ) : editable ? (
            <QuoteReminderForm orgId={orgId} on={reminders.on} />
          ) : (
            <p className="text-sm">
              תזכורות אוטומטיות ללקוח: <span className="font-medium">{reminders.on ? "פעילות" : "כבויות"}</span>
            </p>
          )}
        </CardBody>
      </Card>
      <section aria-labelledby="quote-design-preview" className="space-y-2">
        <h2 id="quote-design-preview" className="text-base font-semibold">
          תצוגה מקדימה (הצעה לדוגמה, אחרי שמירה)
        </h2>
        <QuoteDocument data={sample} headingLevel={3} />
      </section>
    </div>
  );
}
