"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveCardUpdateNoticeAction } from "./actions";

/**
 * SUB-08, owner (789) ב "כהודעת שירות": after a failed automatic recurring charge the customer gets one service message with
 * the clearing provider's secure page to update the card (on by default). Owners and admins.
 */
export function CardUpdateNoticeForm({ orgId, on }: { orgId: string; on: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveCardUpdateNoticeAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} noValidate className="space-y-3">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="recurring_charge_customer_notice" defaultChecked={on} className="mt-1 size-4 accent-accent" />
        <span>הודעה ללקוח כשחיוב אוטומטי של חיוב חוזר נכשל</span>
      </label>
      <p className="text-sm text-ink-soft">
        אחרי הכישלון הראשון של חיוב בכרטיס השמור, הלקוח מקבל הודעת שירות אחת (SMS או אימייל) עם קישור לדף המאובטח של ספק הסליקה, שבו
        מעדכנים את אמצעי התשלום. ההודעה לא יוצאת אם הלקוח כבר עדכן כרטיס או שהמחזור שולם. הנוסח בתבניות ההודעה.
      </p>
      <FormError message={failure?.message} />
      <FormNotice message={state?.ok ? state.message : null} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}
