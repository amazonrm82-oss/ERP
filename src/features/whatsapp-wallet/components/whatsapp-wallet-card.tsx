import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextLink } from "@/components/ui/text-link";
import { SupportContact } from "@/features/support/components/support-contact";
import { formatDateTime, formatMoney, formatNumber } from "@/lib/format";

import { whatsappPurchaseBlockedText, type WhatsAppPackOffer } from "../purchase";
import {
  shekelText,
  WHATSAPP_CATEGORY_LABELS,
  WHATSAPP_MOVEMENT_LABELS,
  WHATSAPP_PRICE_NOTE,
  WHATSAPP_WALLET_TEXT,
  whatsappWalletLine,
  type WhatsAppWallet,
} from "../wallet";

import { WhatsAppPackBuy } from "./whatsapp-pack-buy";

/** What the plan screen knows to offer a load (null = no purchase here: the WhatsApp settings page, or the platform's view). */
export type WhatsAppPurchase = { orgId: string; providerReady: boolean; owner: boolean; hasMethod: boolean; offers: WhatsAppPackOffer[] };

/**
 * WA-06 (owner (751) א): the prepaid WhatsApp wallet, this month's use per category with its price, the loads on sale and the
 * last movements (owners and admins). With `purchase` the owner loads it here; without it a line points to the plan screen.
 */
export function WhatsAppWalletCard({
  wallet,
  id = "whatsapp-wallet-title",
  purchase = null,
  planHref = null,
}: {
  wallet: WhatsAppWallet;
  id?: string;
  purchase?: WhatsAppPurchase | null;
  planHref?: string | null;
}) {
  const inApp = purchase !== null && purchase.providerReady;
  const blocked = purchase ? whatsappPurchaseBlockedText({ ...purchase, packs: wallet.packs }) : null;
  const canBuy = inApp && blocked === null;
  const low = wallet.loaded && wallet.lowAtAgorot !== null && wallet.balanceAgorot <= wallet.lowAtAgorot;
  const usedMessages = wallet.usage.reduce((n, u) => n + u.messages, 0);
  const usedAgorot = wallet.usage.reduce((n, u) => n + u.amountAgorot, 0);
  return (
    <Card aria-labelledby={id}>
      <CardHeader id={id} title="ארנק הודעות WhatsApp" />
      <CardBody className="space-y-4">
        <p className="flex flex-wrap items-center gap-2 text-md">
          <bdi className="text-lead font-semibold tabular-nums">{shekelText(wallet.balanceAgorot)}</bdi>
          {!wallet.loaded ? <Badge tone="neutral">לא נטען</Badge> : low ? <Badge tone="danger">יתרה נמוכה</Badge> : <Badge tone="success">פעיל</Badge>}
        </p>
        <p className="text-md">{whatsappWalletLine(wallet)}</p>
        {wallet.inPlan === false ? <p className="text-sm text-ink-soft">WhatsApp אינו כלול בחבילה הנוכחית. כדי לטעון את הארנק צריך חבילה שכוללת WhatsApp.</p> : null}
        <p className="text-md text-ink-soft">{WHATSAPP_WALLET_TEXT}</p>

        <div>
          <h3 className="mb-2 text-md font-semibold">החודש לפי סוג הודעה</h3>
          <ul className="divide-y divide-line text-sm" aria-label="שימוש החודש לפי סוג הודעה">
            {wallet.usage.map((u) => (
              <li key={u.category} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span>
                  {WHATSAPP_CATEGORY_LABELS[u.category]}
                  <span className="ms-2 text-ink-soft">{u.priceAgorot === null ? "אין מחיר, לא נשלח" : `${shekelText(u.priceAgorot)} להודעה`}</span>
                </span>
                <span className="tabular-nums">{`${formatNumber(u.messages)} הודעות · ${shekelText(u.amountAgorot)}`}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm text-ink-soft">{`סך הכול החודש: ${formatNumber(usedMessages)} הודעות, ${shekelText(usedAgorot)}. ${WHATSAPP_PRICE_NOTE}`}</p>
        </div>

        {purchase ? (
          <div className="space-y-2">
            {wallet.packs.length > 0 ? (
              <ul className="grid gap-2 sm:grid-cols-3" aria-label="סכומי טעינה">
                {wallet.packs.map((amount) => {
                  const offer = purchase.offers.find((o) => o.amount === amount);
                  return (
                    <li key={amount} className="space-y-2 rounded-md border border-line px-3 py-2">
                      <span className="block font-medium">{formatMoney(amount)}</span>
                      <span className="block text-sm text-ink-soft">לפני מע&quot;מ</span>
                      {canBuy && offer?.ok ? <WhatsAppPackBuy orgId={purchase.orgId} amount={amount} totalAgorot={offer.totalAgorot} vatRateBp={offer.vatRateBp} /> : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {blocked ? <p className="text-md">{blocked}</p> : null}
            {!inApp || wallet.packs.length === 0 ? <SupportContact /> : null}
          </div>
        ) : planHref ? (
          <p className="text-sm text-ink-soft">
            את הארנק טוענים הבעלים של העסק ב
            <TextLink href={planHref}>&quot;הגדרות &gt; חבילה ושימוש&quot;</TextLink>
            .
          </p>
        ) : null}

        {wallet.movements.length > 0 ? (
          <div>
            <h3 className="mb-2 text-md font-semibold">תנועות אחרונות</h3>
            <ul className="divide-y divide-line text-sm">
              {wallet.movements.map((m, i) => (
                <li key={`${m.at}-${i}`} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                  <span>
                    {WHATSAPP_MOVEMENT_LABELS[m.kind]}
                    {m.category ? ` (${WHATSAPP_CATEGORY_LABELS[m.category]})` : ""}
                    <span className="ms-2 text-ink-soft">{formatDateTime(m.at)}</span>
                  </span>
                  <span className="tabular-nums">
                    <bdi dir="ltr">{m.amountAgorot > 0 ? `+${shekelText(m.amountAgorot)}` : shekelText(m.amountAgorot)}</bdi>
                    <span className="ms-2 text-ink-soft">
                      יתרה: <bdi>{shekelText(m.balanceAfter)}</bdi>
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
