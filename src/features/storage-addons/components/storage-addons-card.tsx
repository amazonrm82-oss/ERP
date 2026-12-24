import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SupportContact } from "@/features/support/components/support-contact";
import { formatDate, formatMoney } from "@/lib/format";

import {
  STORAGE_ADDON_TEXT,
  bytesToGb,
  gbText,
  limitWith,
  overStorageLimit,
  priceChangeLine,
  lapsedLine,
  renewalLine,
  scheduledLine,
  storageAddonBlockedText,
  storageAddonNotice,
  type StorageAddonOffer,
  type StorageAddons,
} from "../addons";

import { StorageAddonChoose, StorageAddonKeep, StorageAddonRemove } from "./storage-addon-choose";

/**
 * BIL-13 storage add-ons (backlog 20א, owner (862)-(865)): more storage on the subscription. Shown while a size is on sale or
 * the business holds an add-on; the owner adds, enlarges, shrinks or removes it here.
 */
export function StorageAddonsCard({ orgId, addons, offers, providerReady, id = "storage-addons-title" }: { orgId: string; addons: StorageAddons; offers: StorageAddonOffer[]; providerReady: boolean; id?: string }) {
  const blocked = storageAddonBlockedText({ providerReady, addons });
  const notice = storageAddonNotice({ providerReady, addons });
  const held = addons.addon?.gb ?? null;
  const scheduled = addons.addon?.nextGb !== null && addons.addon?.nextGb !== undefined;
  const free = addons.owner && !addons.busy;
  const canRemove = free && held !== null && !(scheduled && addons.addon?.nextGb === 0);
  const canKeep = free && held !== null && scheduled && blocked === null;
  const overAfterRemove = addons.planGb !== null && addons.usedBytes > addons.planGb * 1024 ** 3;
  const lines = [lapsedLine(addons), scheduledLine(addons, formatDate), renewalLine(addons, formatMoney, formatDate), priceChangeLine(addons, formatMoney, formatDate)].filter((l): l is string => l !== null);
  return (
    <Card aria-labelledby={id}>
      <CardHeader id={id} title="אחסון נוסף" />
      <CardBody className="space-y-4">
        <p className="text-md">
          {held !== null ? `תוספת בתוקף: ${gbText(held)}${addons.addon?.monthlyAgorot ? `, ${formatMoney(addons.addon.monthlyAgorot)} לחודש לפני מע"מ` : ""}` : "אין תוספת אחסון."}
          {addons.limitGb !== null ? (
            <span className="block text-sm text-ink-soft">
              {`בשימוש ${gbText(bytesToGb(addons.usedBytes))} מתוך ${gbText(addons.limitGb)}`}
              {addons.planGb !== null && held !== null ? ` (${gbText(addons.planGb)} בחבילה + ${gbText(held)} תוספת)` : null}
            </span>
          ) : null}
        </p>
        {overStorageLimit(addons) ? <p className="text-md font-medium">השימוש גבוה מהמכסה. אי אפשר להעלות קבצים חדשים עד שתפנו מקום או תוסיפו אחסון.</p> : null}
        {lines.map((line) => (
          <p key={line} className="text-sm">
            {line}
          </p>
        ))}
        <p className="text-sm text-ink-soft">{STORAGE_ADDON_TEXT}</p>
        {addons.sizes.length > 0 ? (
          <ul className="grid gap-2 sm:grid-cols-3" aria-label="תוספות אחסון">
            {addons.sizes.map((size) => {
              const after = limitWith(addons, size.gb);
              const offer = offers.find((o) => o.gb === size.gb);
              const isHeld = held === size.gb;
              const show = offer?.ok === true && !isHeld && free && (offer.action === "schedule" || blocked === null);
              return (
                <li key={size.gb} className="space-y-2 rounded-md border border-line px-3 py-2">
                  <span className="block font-medium">{`+${gbText(size.gb)}`}</span>
                  <span className="block text-sm text-ink-soft">{`${formatMoney(size.priceAgorot)} לחודש לפני מע"מ`}</span>
                  {after !== null ? <span className="block text-sm text-ink-soft">{`מכסה כוללת: ${gbText(after)}`}</span> : null}
                  {isHeld ? <span className="block text-sm font-medium">התוספת שבתוקף</span> : null}
                  {show && offer?.ok ? <StorageAddonChoose orgId={orgId} offer={offer} replacing={held} /> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {notice ? <p className="text-md">{notice}</p> : null}
        {addons.sizes.length > 0 && !providerReady ? <SupportContact /> : null}
        {canKeep && held !== null ? <StorageAddonKeep orgId={orgId} gb={held} /> : null}
        {canRemove ? <StorageAddonRemove orgId={orgId} overAfter={overAfterRemove} endsOn={addons.renewsOn} /> : null}
      </CardBody>
    </Card>
  );
}
