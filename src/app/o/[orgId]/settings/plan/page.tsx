import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/chart";
import { EmptyState } from "@/components/ui/feedback";
import { AiPacksCard } from "@/features/ai-packs/components/ai-packs-card";
import { showAiPacks } from "@/features/ai-packs/packs";
import { getAiPackOffers, getAiPacks } from "@/features/ai-packs/queries";
import { StorageAddonsCard } from "@/features/storage-addons/components/storage-addons-card";
import { showStorageAddons } from "@/features/storage-addons/addons";
import { getStorageAddonOffers, getStorageAddons } from "@/features/storage-addons/queries";
import { PlanCards } from "@/features/plans/components/plan-cards";
import { listPlanCards } from "@/features/plans/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getPlanUsage } from "@/features/settings/plan-usage";
import { SmsBalanceCard } from "@/features/sms-balance/components/sms-balance-card";
import { getSmsBalance, getSmsPackOffers } from "@/features/sms-balance/queries";
import { WhatsAppWalletCard } from "@/features/whatsapp-wallet/components/whatsapp-wallet-card";
import { getWhatsAppPackOffers, getWhatsAppWallet } from "@/features/whatsapp-wallet/queries";
import { showWhatsAppWallet } from "@/features/whatsapp-wallet/wallet";
import { getOrgContextForOwner } from "@/features/shell/queries";
import { trialEndBannerText } from "@/features/trial-end/notice";
import { getTrialEndNotice } from "@/features/trial-end/queries";
import { SupportContact } from "@/features/support/components/support-contact";
import { BillingPanel } from "@/features/subscription-billing/components/billing-panel";
import { getBillingSummary } from "@/features/subscription-billing/queries";
import { cn } from "@/lib/cn";
import { daysUntil, formatDate, formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "חבילה ושימוש" };

type Props = { params: Promise<{ orgId: string }> };

const STATUS: Record<string, string> = {
  trialing: "תקופת ניסיון",
  active: "פעילה",
  past_due: "התשלום לא עבר",
  canceled: "בוטלה",
  cancelled: "בוטלה",
};

// FXU-04: the plan and its usage; BIL-02..BIL-07: choosing and paying for the plan (while a billing provider is offered).
export default async function PlanUsagePage({ params }: Props) {
  const { orgId } = await params;
  // also for the owner of a business closed until payment: choosing a plan is the way back (BIL-09)
  const { role } = await getOrgContextForOwner(orgId);
  if (!isAdminRole(role)) {
    return (
      <Card>
        <EmptyState kind="locked" title="פנו לבעלים של העסק" description="את החבילה ואת השימוש בה רואים הבעלים ומנהלי המערכת של העסק." />
      </Card>
    );
  }
  const plan = await getPlanUsage(orgId);
  if (!plan) {
    return null;
  }
  const trialDays = plan.status === "trialing" ? daysUntil(plan.trialEndsAt) : null;
  const [cards, trialEnd, smsBalance, billing, smsOffers, waWallet, aiPacks, storageAddons] = await Promise.all([
    listPlanCards(orgId, plan.planKey),
    getTrialEndNotice(orgId),
    getSmsBalance(orgId),
    getBillingSummary(orgId),
    getSmsPackOffers(orgId),
    getWhatsAppWallet(orgId),
    getAiPacks(orgId),
    getStorageAddons(orgId),
  ]);
  // WA-06 (owner (751) א): the loads on sale are set by the platform owner; their prices are quoted by the database
  const waOffers = waWallet && waWallet.inPlan ? await getWhatsAppPackOffers(orgId, waWallet.packs) : [];
  // BIL-13 (owner (822) א): AI credit packs, quoted only while the platform owner put a size on sale
  const aiOffers = aiPacks && aiPacks.packs.length > 0 ? await getAiPackOffers(orgId, aiPacks) : [];
  // BIL-13 storage add-ons (owner (862)-(865)): what each size on sale does and costs now, as the database computes it
  const storageOffers = storageAddons && storageAddons.sizes.length > 0 ? await getStorageAddonOffers(orgId, storageAddons) : [];
  // BIL-02: only available plans are offered (the current one too, to change its seats or cycle)
  const billingPlans = cards
    .filter((card) => card.availability === "available" || card.current)
    .map((card) => ({ key: card.key, name: card.name_he, monthly: card.price_monthly_agorot, annual: card.price_annual_agorot, unit: card.price_unit }));
  // BIL-08: an ended trial says so only while the trial-end switch covers the business; else it is just the plan
  const trialOver = trialDays !== null && trialDays <= 0;
  const statusKey = trialOver && !trialEnd ? "active" : plan.status;

  return (
    <div className="space-y-5">
      <Card aria-labelledby="plan-title">
        <CardHeader id="plan-title" title="החבילה" />
        <CardBody className="space-y-2">
          <p className="flex flex-wrap items-center gap-2 text-lead font-semibold">
            {plan.planName}
            <Badge tone={statusKey === "past_due" ? "danger" : statusKey === "trialing" ? "accent" : "success"}>{STATUS[statusKey] ?? statusKey}</Badge>
          </p>
          {trialDays !== null && trialDays > 0 ? (
            <p className="text-md text-ink-soft">{`נשארו ${formatNumber(trialDays)} ימי ניסיון, עד ${formatDate(plan.trialEndsAt)}.`}</p>
          ) : null}
          {trialEnd ? <p className="text-md font-medium">{trialEndBannerText(trialEnd)}</p> : null}
          {billing?.providerReady ? null : (
            <>
              <p className="text-md text-ink-soft">תשלום ושינוי חבילה מתוך המערכת עוד לא זמינים. כדי לשנות חבילה, דברו איתנו:</p>
              <SupportContact />
            </>
          )}
        </CardBody>
      </Card>

      <Card aria-labelledby="plans-title">
        <CardHeader id="plans-title" title="החבילות" />
        <CardBody>
          <PlanCards orgId={orgId} plans={cards} />
        </CardBody>
      </Card>

      {/* BIL-02..BIL-07 (owner (419) א): Mexuz's own billing; a charge is made by the background worker */}
      {billing ? <BillingPanel orgId={orgId} summary={billing.summary} providerReady={billing.providerReady} plans={billingPlans} /> : null}

      <Card aria-labelledby="usage-title">
        <CardHeader id="usage-title" title="שימוש מול מכסות החבילה" />
        <ul className="divide-y divide-line">
          {plan.usage.map((row) => {
            const share = row.limit ? Math.min(row.used / row.limit, 1) : 0;
            const near = row.limit !== null && share >= 0.8;
            // a number with a Latin unit keeps its order inside the Hebrew line
            const amount = (n: number) => (row.unit ? <bdi dir="ltr">{`${formatNumber(n)} ${row.unit}`}</bdi> : formatNumber(n));
            return (
              <li key={row.key} className="px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{row.label}</span>
                  <span className={cn("text-md tabular-nums", near ? "font-semibold text-danger" : "text-ink-soft")}>
                    {row.limit === null ? (
                      <>
                        {amount(row.used)} · ללא הגבלה
                      </>
                    ) : (
                      <>
                        {amount(row.used)} מתוך {amount(row.limit)}
                        {/* DSN-13: said in words too, not by the red colour alone */}
                        {near ? " · קרוב למכסה" : null}
                      </>
                    )}
                  </span>
                </div>
                {row.limit !== null ? (
                  <Meter
                    label={row.label}
                    value={row.used}
                    max={row.limit}
                    valueText={`${formatNumber(row.used)} מתוך ${formatNumber(row.limit)}${near ? ", קרוב למכסה" : ""}`}
                    tone={near ? "alert" : "bar"}
                    className="mt-2"
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      </Card>

      {/* SMS-06 (owner, 18 November 2026): SMS is paid from a prepaid balance of segments, not from the plan */}
      {/* SMS-04 / BIL-13 (owner (510) א): the owner buys a pack here, through the billing layer */}
      {smsBalance ? (
        <SmsBalanceCard
          balance={smsBalance}
          purchase={
            billing
              ? { orgId, providerReady: billing.providerReady, owner: billing.summary.owner, hasMethod: billing.summary.method !== null, offers: smsOffers }
              : null
          }
        />
      ) : null}

      {/* WA-06 (owner (750) ב, (751) א): WhatsApp messages the business sends are paid from a prepaid wallet; the inbox is in the plan */}
      {/* review 5: also shown when the plan lost the inbox but the wallet holds (or owes) money; buying only with the inbox */}
      {waWallet && showWhatsAppWallet(waWallet) ? (
        <WhatsAppWalletCard
          wallet={waWallet}
          purchase={
            billing && waWallet.inPlan
              ? { orgId, providerReady: billing.providerReady, owner: billing.summary.owner, hasMethod: billing.summary.method !== null, offers: waOffers }
              : null
          }
        />
      ) : null}

      {/* BIL-13 (owner (822) א): AI credits beyond the plan's quota; hidden until the platform owner sets their prices */}
      {aiPacks && showAiPacks(aiPacks) ? (
        <AiPacksCard
          packs={aiPacks}
          purchase={
            billing
              ? { orgId, providerReady: billing.providerReady, owner: billing.summary.owner, hasMethod: billing.summary.method !== null, offers: aiOffers }
              : null
          }
        />
      ) : null}

      {/* BIL-13 storage add-ons (backlog 20א): a monthly line on the renewal; hidden until the platform owner prices a size */}
      {storageAddons && showStorageAddons(storageAddons) ? (
        <StorageAddonsCard orgId={orgId} addons={storageAddons} offers={storageOffers} providerReady={billing?.providerReady ?? false} />
      ) : null}
    </div>
  );
}
