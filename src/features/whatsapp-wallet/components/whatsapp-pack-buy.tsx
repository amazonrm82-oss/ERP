"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormNotice } from "@/components/ui/feedback";
import { formatMoney, formatNumber } from "@/lib/format";

import { buyWhatsAppPackAction } from "../actions";

const newKey = () => crypto.randomUUID();

/** WA-06 (owner (751) א): one load amount's buy button, with the total (VAT included) asked first. */
export function WhatsAppPackBuy({ orgId, amount, totalAgorot, vatRateBp }: { orgId: string; amount: number; totalAgorot: number; vatRateBp: number }) {
  // one request key per confirmed purchase: a double click answers the same request
  const [key, setKey] = useState(newKey);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <ConfirmButton
        variant="secondary"
        title={`לטעון ${formatMoney(amount)} לארנק ה-WhatsApp?`}
        description={`תחויבו עכשיו ${formatMoney(totalAgorot)} (כולל מע"מ ${formatNumber(vatRateBp / 100)}%) באמצעי התשלום השמור. הסכום ייטען לארנק כשהחיוב יעבור.`}
        confirmLabel="טעינה ותשלום"
        action={async () => {
          const result = await buyWhatsAppPackAction(orgId, key, amount, totalAgorot);
          if (result.ok) setNotice(result.message ?? null);
          return result;
        }}
        onDone={() => setKey(newKey())}
      >
        טעינה
      </ConfirmButton>
      <FormNotice message={notice} />
    </div>
  );
}
