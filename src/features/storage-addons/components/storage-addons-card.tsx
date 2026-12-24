import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SupportContact } from "@/features/support/components/support-contact";
import { formatDate, formatMoney } from "@/lib/format";

import { STORAGE_ADDON_TEXT, bytesToGb, gbText, limitWith, overStorageLimit, renewalLine, storageAddonBlockedText, storageAddonRemoveBlockedText, type StorageAddons } from "../addons";

import { StorageAddonChoose, StorageAddonRemove } from "./storage-addon-choose";

/**
 * BIL-13 storage add-ons (backlog 20א): more storage as a monthly line on the renewal. Shown while a size is on sale or the
 * business holds an add-on; the owner chooses, changes or removes it here.
 */
export function StorageAddonsCard({ orgId, addons, providerReady, id = "storage-addons-title" }: { orgId: string; addons: StorageAddons; providerReady: boolean; id?: string }) {
  const blocked = storageAddonBlockedText({ providerReady, addons });
  const canChoose = blocked === null;
  const canRemove = addons.owner && !addons.busy && addons.addon !== null;
  const renewal = renewalLine(addons, formatMoney, formatDate);
  const overAfterRemove = addons.planGb !== null && addons.usedBytes > addons.planGb * 1024 ** 3;
  return (
    <Card aria-labelledby={id}>
      <CardHeader id={id} title="אחסון נוסף" />
      <CardBody className="space-y-4">
        <p className="text-md">
          {addons.addon ? `תוספת פעילה: ${gbText(addons.addon.gb)}, ${formatMoney(addons.addon.monthlyAgorot)} לחודש לפני מע"מ` : "אין תוספת אחסון."}
          {addons.limitGb !== null ? (
            <span className="block text-sm text-ink-soft">
              {`בשימוש ${gbText(bytesToGb(addons.usedBytes))} מתוך ${gbText(addons.limitGb)}`}
              {addons.planGb !== null && addons.addon ? ` (${gbText(addons.planGb)} בחבילה + ${gbText(addons.addon.gb)} תוספת)` : null}
            </span>
          ) : null}
        </p>
        {overStorageLimit(addons) ? <p className="text-md font-medium">השימוש גבוה מהמכסה. אי אפשר להעלות קבצים חדשים עד שתפנו מקום או תוסיפו אחסון.</p> : null}
        {renewal ? <p className="text-sm">{renewal}</p> : null}
        <p className="text-sm text-ink-soft">{STORAGE_ADDON_TEXT}</p>
        {addons.sizes.length > 0 ? (
          <ul className="grid gap-2 sm:grid-cols-3" aria-label="תוספות אחסון">
            {addons.sizes.map((size) => {
              const held = addons.addon?.gb === size.gb;
              const after = limitWith(addons, size.gb);
              return (
                <li key={size.gb} className="space-y-2 rounded-md border border-line px-3 py-2">
                  <span className="block font-medium">{`+${gbText(size.gb)}`}</span>
                  <span className="block text-sm text-ink-soft">{`${formatMoney(size.priceAgorot)} לחודש לפני מע"מ`}</span>
                  {after !== null ? <span className="block text-sm text-ink-soft">{`מכסה כוללת: ${gbText(after)}`}</span> : null}
                  {held ? <span className="block text-sm font-medium">התוספת הפעילה</span> : null}
                  {canChoose && !held ? <StorageAddonChoose orgId={orgId} gb={size.gb} priceAgorot={size.priceAgorot} replacing={addons.addon?.gb ?? null} /> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {blocked && addons.sizes.length > 0 ? <p className="text-md">{blocked}</p> : null}
        {addons.sizes.length > 0 && !providerReady ? <SupportContact /> : null}
        {canRemove ? <StorageAddonRemove orgId={orgId} overAfter={overAfterRemove} /> : null}
        {storageAddonRemoveBlockedText(addons) ? <p className="text-sm">{storageAddonRemoveBlockedText(addons)}</p> : null}
      </CardBody>
    </Card>
  );
}
