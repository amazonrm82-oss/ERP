import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SupportContact } from "@/features/support/components/support-contact";
import { formatDateTime, formatMoney, formatNumber } from "@/lib/format";

import { AI_PACK_MOVEMENT_LABELS, AI_PACK_TEXT, aiPackBlockedText, type AiPackOffer, type AiPacks } from "../packs";

import { AiPackBuy } from "./ai-pack-buy";

export type AiPackPurchase = { orgId: string; providerReady: boolean; owner: boolean; hasMethod: boolean; offers: AiPackOffer[] };

/**
 * BIL-13 (owner (822) א): AI credits beyond the plan's monthly quota. Shown while a pack is on sale or the business holds
 * bought credits; with `purchase` the owner buys here.
 */
export function AiPacksCard({ packs, purchase, id = "ai-packs-title" }: { packs: AiPacks; purchase: AiPackPurchase | null; id?: string }) {
  const inApp = purchase !== null && purchase.providerReady;
  const blocked = purchase && packs.packs.length > 0 ? aiPackBlockedText(purchase) : null;
  const canBuy = inApp && blocked === null;
  return (
    <Card aria-labelledby={id}>
      <CardHeader id={id} title="קרדיטי AI נוספים" />
      <CardBody className="space-y-4">
        <p className="text-md">
          {`קרדיטים שנרכשו: `}
          <bdi className="font-semibold tabular-nums">{formatNumber(packs.balance)}</bdi>
          {packs.planQuota !== null ? ` · החודש נוצלו ${formatNumber(packs.used)} מתוך ${formatNumber(packs.planQuota)} הכלולים בחבילה` : null}
        </p>
        <p className="text-sm text-ink-soft">{AI_PACK_TEXT}</p>
        {packs.packs.length > 0 ? (
          <ul className="grid gap-2 sm:grid-cols-3" aria-label="חבילות קרדיטי AI">
            {packs.packs.map((pack) => {
              const offer = purchase?.offers.find((o) => o.credits === pack.credits);
              return (
                <li key={pack.credits} className="space-y-2 rounded-md border border-line px-3 py-2">
                  <span className="block font-medium">{`${formatNumber(pack.credits)} קרדיטים`}</span>
                  <span className="block text-sm text-ink-soft">{`${formatMoney(pack.priceAgorot)} לפני מע"מ`}</span>
                  {canBuy && purchase && offer?.ok ? <AiPackBuy orgId={purchase.orgId} credits={pack.credits} totalAgorot={offer.totalAgorot} vatRateBp={offer.vatRateBp} /> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {blocked ? <p className="text-md">{blocked}</p> : null}
        {packs.packs.length > 0 && !inApp ? <SupportContact /> : null}
        {packs.movements.length > 0 ? (
          <div>
            <h3 className="mb-2 text-md font-semibold">תנועות אחרונות</h3>
            <ul className="divide-y divide-line text-sm">
              {packs.movements.map((m, i) => (
                <li key={`${m.at}-${i}`} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span>
                    {AI_PACK_MOVEMENT_LABELS[m.kind]}
                    <span className="ms-2 text-ink-soft">{formatDateTime(m.at)}</span>
                  </span>
                  <span className="tabular-nums">
                    <bdi dir="ltr">{m.amount > 0 ? `+${formatNumber(m.amount)}` : formatNumber(m.amount)}</bdi>
                    <span className="ms-2 text-ink-soft">
                      יתרה: <bdi>{formatNumber(m.balanceAfter)}</bdi>
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}
