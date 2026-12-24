"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormNotice } from "@/components/ui/feedback";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";

import { setStorageAddonAction } from "../actions";
import { gbText, type StorageAddonOffer } from "../addons";

const newKey = () => crypto.randomUUID();

/** BIL-13 storage add-ons: choose one size; a first or larger one is charged now (asked first), a smaller one waits. */
export function StorageAddonChoose({ orgId, offer, replacing }: { orgId: string; offer: StorageAddonOffer & { ok: true }; replacing: number | null }) {
  // one request key per confirmed choice: a double click answers the same request
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  const charged = offer.action !== "schedule";
  const title = offer.action === "add" ? `להוסיף ${gbText(offer.gb)} אחסון?` : offer.action === "upgrade" ? `להגדיל את התוספת ל-${gbText(offer.gb)}?` : `להקטין את התוספת ל-${gbText(offer.gb)}?`;
  const description =
    offer.action !== "schedule"
      ? `תחויבו עכשיו ${formatMoney(offer.totalAgorot)} (כולל מע"מ ${formatNumber(offer.vatRateBp / 100)}%) על ${formatNumber(offer.daysLeft)} הימים שנותרו בתקופה${offer.cycle === "annual" ? " השנתית" : ""}${offer.action === "upgrade" ? ", לפי ההפרש בין הגדלים" : ""}. התוספת תיכנס לתוקף כשהחיוב יעבור.`
      : `הגודל הנוכחי${replacing ? ` (${gbText(replacing)})` : ""} נשאר בתוקף עד סוף התקופה ששולמה${offer.startsOn ? `, ${formatDate(offer.startsOn)}` : ""}, בלי החזר. מהחידוש הבא תחויבו לפי הגודל החדש.`;
  const shownTotal = offer.action !== "schedule" ? offer.totalAgorot : null;
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title={title}
        description={description}
        confirmLabel={charged ? "אישור ותשלום" : "הקטנה"}
        action={async () => {
          const result = await setStorageAddonAction(orgId, key, offer.gb, shownTotal);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
        onDone={() => setKey(newKey())}
      >
        {offer.action === "add" ? "הוספה" : offer.action === "upgrade" ? "הגדלה לגודל הזה" : "הקטנה לגודל הזה"}
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}

/** BIL-13 storage add-ons: remove the add-on at the end of the paid period (or at once with none running); files stay. */
export function StorageAddonRemove({ orgId, overAfter, endsOn }: { orgId: string; overAfter: boolean; endsOn: string | null }) {
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        title="להסיר את תוספת האחסון?"
        description={`${endsOn ? `התוספת נשארת בתוקף עד סוף התקופה ששולמה, ${formatDate(endsOn)}, בלי החזר. ` : ""}${
          overAfter
            ? "השימוש הנוכחי גבוה ממכסת החבילה. שום קובץ לא יימחק, אבל אחרי ההסרה אי אפשר יהיה להעלות קבצים חדשים עד שתפנו מקום."
            : "אחר כך המכסה תחזור למכסת החבילה, והתוספת לא תחויב עוד."
        }`}
        confirmLabel="הסרה"
        action={async () => {
          const result = await setStorageAddonAction(orgId, key, null, null);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
        onDone={() => setKey(newKey())}
      >
        הסרת התוספת
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}

/** BIL-13 storage add-ons: keep the size in force (cancels a scheduled smaller size or removal). */
export function StorageAddonKeep({ orgId, gb }: { orgId: string; gb: number }) {
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title="לבטל את השינוי המתוכנן?"
        description={`התוספת של ${gbText(gb)} תישאר, ותחויב בחידוש הבא כרגיל.`}
        confirmLabel="ביטול השינוי"
        action={async () => {
          const result = await setStorageAddonAction(orgId, key, gb, null);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
        onDone={() => setKey(newKey())}
      >
        השארת התוספת
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}
