"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";

import { approveCampaignAction, cancelCampaignAction, deleteCampaignAction, prepareCampaignAction } from "../actions";
import { CAMPAIGN_SEND_NOTE, costLines, type CampaignEstimate, type CampaignStatus } from "../model";
import { campaignsPath } from "../paths";

type Props = {
  orgId: string;
  campaignId: string;
  status: CampaignStatus;
  canWrite: boolean;
  canApprove: boolean;
  estimate: CampaignEstimate | null;
};

const n = (v: number) => v.toLocaleString("he-IL");

/** The estimate as the person reads it before the approval: who gets the message, who does not and why, and the cost. */
export function EstimateView({ estimate }: { estimate: CampaignEstimate }) {
  return (
    <div className="space-y-2 text-md">
      <p className="text-ink">
        <strong>{n(estimate.eligible)}</strong> נמענים יקבלו את ההודעה, מתוך {n(estimate.recipients)} בסגמנט.
      </p>
      {estimate.no_address > 0 || estimate.no_consent > 0 ? (
        <ul className="list-disc space-y-1 ps-5 text-sm text-ink-soft">
          {estimate.no_address > 0 ? <li>{n(estimate.no_address)} בלי כתובת בערוץ הזה.</li> : null}
          {estimate.no_consent > 0 ? <li>{n(estimate.no_consent)} בלי הסכמה רשומה לדיוור, או שביקשו הסרה או שנחסמו.</li> : null}
        </ul>
      ) : null}
      <ul className="space-y-1 text-sm text-ink-soft">
        {costLines(estimate).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="text-sm text-ink-soft">{CAMPAIGN_SEND_NOTE}</p>
    </div>
  );
}

/** Prepare and estimate, approve (owners and admins, against the count shown), cancel and delete a draft (CMP-01). */
export function CampaignControls({ orgId, campaignId, status, canWrite, canApprove, estimate }: Props) {
  const router = useRouter();
  const [shown, setShown] = useState<CampaignEstimate | null>(estimate);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function prepare() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await prepareCampaignAction(orgId, campaignId);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setShown(result.data ?? null);
      router.refresh();
    });
  }

  if (status === "draft") {
    return (
      <div className="space-y-4">
        {shown ? <EstimateView estimate={shown} /> : <p className="text-md text-ink-soft">עוד לא הוכנה רשימת נמענים. הכינו אותה כדי לראות כמה יקבלו את ההודעה ומה העלות.</p>}
        <FormError message={error} />
        <FormNotice message={notice} />
        <div className="flex flex-wrap gap-2">
          {canWrite ? (
            <Button variant="secondary" onClick={prepare} loading={pending}>
              {shown ? "הכנה מחדש והערכה" : "הכנת נמענים והערכה"}
            </Button>
          ) : null}
          {canApprove && shown ? (
            <ConfirmButton
              variant="primary"
              size="md"
              title="לאשר את הקמפיין?"
              description={`עד ${n(shown.eligible)} הודעות שיווק יישלחו דרך תור השליחה, בקצב הרגיל ובשעות השליחה של העסק. רשימת הנמענים תוכן מחדש רגע לפני האישור.`}
              confirmLabel="אישור ושליחה"
              disabled={shown.eligible === 0}
              action={async () => {
                const result = await approveCampaignAction(orgId, campaignId, shown.eligible);
                if (result.ok) router.refresh();
                return result.ok ? { ok: true } : result;
              }}
            >
              אישור הקמפיין
            </ConfirmButton>
          ) : null}
          {canWrite ? (
            <ConfirmButton
              title="למחוק את הטיוטה?"
              confirmLabel="מחיקה"
              action={async () => {
                const result = await deleteCampaignAction(orgId, campaignId);
                if (result.ok) router.push(campaignsPath(orgId));
                return result;
              }}
            >
              מחיקת הטיוטה
            </ConfirmButton>
          ) : null}
        </div>
        {!canApprove && shown ? <p className="text-sm text-ink-soft">את הקמפיין מאשרים בעלי העסק או מנהל מערכת.</p> : null}
      </div>
    );
  }
  if ((status === "approved" || status === "sending") && canApprove) {
    return (
      <ConfirmButton
        title="לבטל את הקמפיין?"
        description="הודעות שעוד לא יצאו לא יישלחו. הודעות שכבר נשלחו לא חוזרות."
        confirmLabel="ביטול הקמפיין"
        action={async () => {
          const result = await cancelCampaignAction(orgId, campaignId);
          if (result.ok) router.refresh();
          return result;
        }}
      >
        ביטול הקמפיין
      </ConfirmButton>
    );
  }
  return null;
}
