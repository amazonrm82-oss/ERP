"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveAutoDocumentsAction } from "../actions";
import type { AutoDocumentSettings } from "../queries";
import { RECURRING_CYCLE_DOCUMENT_OPTIONS } from "../settings";

/**
 * SUB-02: which document the invoice provider issues by itself for each recurring billing cycle. Owners and admins; off by
 * default. Works only while an invoice provider is connected (the database judges it at the cycle).
 */
export function AutoDocumentsForm({ orgId, settings }: { orgId: string; settings: AutoDocumentSettings }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveAutoDocumentsAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const recurring = (failure?.values?.recurring_cycle_document as string | undefined) ?? settings.recurringCycleDocument;
  return (
    <form action={formAction} noValidate className="space-y-4">
      <fieldset className="space-y-2" key={`recurring-${recurring}`}>
        <legend className="text-sm font-medium">מסמך בכל מחזור של חיוב חוזר</legend>
        <p className="text-sm text-ink-soft">
          בכל מחזור נשלחת לספק החשבוניות בקשה להפקת המסמך עם שורות החיוב, והמסמך יוצא ללקוח כמו כל מסמך שהופק. המשימה לנציג וטיוטת ההזמנה נוצרות כרגיל.
          פועל רק כשמחובר ספק חשבוניות.
        </p>
        {RECURRING_CYCLE_DOCUMENT_OPTIONS.map((option) => (
          <label key={option.value} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="recurring_cycle_document"
              value={option.value}
              defaultChecked={recurring === option.value}
              className="mt-1 size-4 accent-accent"
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
      <FormError message={failure?.fieldErrors?.recurring_cycle_document ?? failure?.message} />
      <FormNotice message={state?.ok ? state.message : null} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}
