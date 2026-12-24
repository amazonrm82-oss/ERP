"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormNotice } from "@/components/ui/feedback";
import { formatMoney, formatNumber } from "@/lib/format";

import { buyAiPackAction } from "../actions";

const newKey = () => crypto.randomUUID();

/** BIL-13 (owner (822) א): one AI pack's buy button, with the total (VAT included) asked first. */
export function AiPackBuy({ orgId, credits, totalAgorot, vatRateBp }: { orgId: string; credits: number; totalAgorot: number; vatRateBp: number }) {
  // one request key per confirmed purchase: a double click answers the same request
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title={`לרכוש ${formatNumber(credits)} קרדיטי AI?`}
        description={`תחויבו עכשיו ${formatMoney(totalAgorot)} (כולל מע"מ ${formatNumber(vatRateBp / 100)}%) באמצעי התשלום השמור. הקרדיטים יתווספו כשהחיוב יעבור.`}
        confirmLabel="רכישה ותשלום"
        action={async () => {
          const result = await buyAiPackAction(orgId, key, credits, totalAgorot);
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
