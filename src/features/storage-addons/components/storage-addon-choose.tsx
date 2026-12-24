"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormNotice } from "@/components/ui/feedback";
import { formatMoney } from "@/lib/format";

import { setStorageAddonAction } from "../actions";
import { gbText } from "../addons";

/** BIL-13 storage add-ons: choose one size (replacing the held one), with what it costs asked first. */
export function StorageAddonChoose({ orgId, gb, priceAgorot, replacing }: { orgId: string; gb: number; priceAgorot: number; replacing: number | null }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title={replacing ? `להחליף את התוספת ל-${gbText(gb)}?` : `להוסיף ${gbText(gb)} אחסון?`}
        description={`התוספת נכנסת לתוקף מיד. מהחידוש הבא של המנוי תחויבו ${formatMoney(priceAgorot)} לחודש לפני מע"מ באמצעי התשלום השמור. על שאר התקופה הנוכחית אין חיוב.`}
        confirmLabel={replacing ? "החלפה" : "הוספה"}
        action={async () => {
          const result = await setStorageAddonAction(orgId, gb, priceAgorot);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
      >
        {replacing ? "החלפה לגודל הזה" : "הוספה"}
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}

/** BIL-13 storage add-ons: remove the held add-on; files are never deleted. */
export function StorageAddonRemove({ orgId, overAfter }: { orgId: string; overAfter: boolean }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        title="להסיר את תוספת האחסון?"
        description={
          overAfter
            ? "השימוש הנוכחי גבוה מהמכסה שתישאר. שום קובץ לא יימחק, אבל אי אפשר יהיה להעלות קבצים חדשים עד שתפנו מקום."
            : "המכסה תחזור למכסת החבילה, והתוספת לא תחויב בחידוש הבא."
        }
        confirmLabel="הסרה"
        action={async () => {
          const result = await setStorageAddonAction(orgId, null, null);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
      >
        הסרת התוספת
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}
