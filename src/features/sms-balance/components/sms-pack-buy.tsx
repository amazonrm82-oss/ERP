"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormNotice } from "@/components/ui/feedback";
import { formatMoney, formatNumber } from "@/lib/format";

import { buySmsPackAction } from "../actions";

const newKey = () => crypto.randomUUID();

/** SMS-04 / BIL-13 (owner (510) א): one pack's buy button, with the total (VAT included) asked first. */
export function SmsPackBuy({ orgId, pack, totalAgorot, vatRateBp }: { orgId: string; pack: number; totalAgorot: number; vatRateBp: number }) {
  // one request key per confirmed purchase: a double click answers the same request
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title={`לרכוש ${formatNumber(pack)} מקטעי SMS?`}
        description={`תחויבו עכשיו ${formatMoney(totalAgorot)} (כולל מע"מ ${formatNumber(vatRateBp / 100)}%) באמצעי התשלום השמור. החבילה תיטען ליתרה כשהחיוב יעבור.`}
        confirmLabel="רכישה ותשלום"
        action={async () => {
          const result = await buySmsPackAction(orgId, key, pack, totalAgorot);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
        onDone={() => setKey(newKey())}
      >
        רכישה
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}
