"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveAutoDocumentsAction } from "../actions";
import type { AutoDocumentSettings } from "../queries";
import { PAYMENT_LINK_DOCUMENT_OPTIONS, RECURRING_CYCLE_DOCUMENT_OPTIONS } from "../settings";

type Option = { value: string; label: string };

function Choice({ name, legend, hint, options, checked }: { name: string; legend: string; hint: string; options: Option[]; checked: string }) {
  return (
    <fieldset className="space-y-2" key={`${name}-${checked}`}>
      <legend className="text-sm font-medium">{legend}</legend>
      <p className="text-sm text-ink-soft">{hint}</p>
      {options.map((option) => (
        <label key={option.value} className="flex items-start gap-2 text-sm">
          <input type="radio" name={name} value={option.value} defaultChecked={checked === option.value} className="mt-1 size-4 accent-accent" />
          <span>{option.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * SUB-02, LNK-04: which documents the invoice provider issues by itself: for each recurring billing cycle, and after a
 * payment through a payment link. Owners and admins; both off by default. Works only while an invoice provider is connected
 * (the database judges it each time).
 */
export function AutoDocumentsForm({ orgId, settings }: { orgId: string; settings: AutoDocumentSettings }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveAutoDocumentsAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const recurring = (failure?.values?.recurring_cycle_document as string | undefined) ?? settings.recurringCycleDocument;
  const paymentLink = (failure?.values?.payment_link_document as string | undefined) ?? settings.paymentLinkDocument;
  return (
    <form action={formAction} noValidate className="space-y-4">
      <p className="text-sm text-ink-soft">פועל רק כשמחובר ספק חשבוניות. המסמך יוצא ללקוח כמו כל מסמך שהופק דרך הספק.</p>
      <Choice
        name="recurring_cycle_document"
        legend="מסמך בכל מחזור של חיוב חוזר"
        hint="בכל מחזור נשלחת לספק החשבוניות בקשה להפקת המסמך עם שורות החיוב. המשימה לנציג וטיוטת ההזמנה נוצרות כרגיל."
        options={RECURRING_CYCLE_DOCUMENT_OPTIONS}
        checked={recurring}
      />
      <Choice
        name="payment_link_document"
        legend="מסמך אחרי תשלום בקישור תשלום"
        hint="כשלקוח משלם בקישור והתשלום נרשם, נשלחת לספק החשבוניות בקשה להפקת המסמך על התשלום. על תשלום של חשבונית קיימת תמיד מופקת קבלה."
        options={PAYMENT_LINK_DOCUMENT_OPTIONS}
        checked={paymentLink}
      />
      <FormError message={failure?.fieldErrors?.recurring_cycle_document ?? failure?.fieldErrors?.payment_link_document ?? failure?.message} />
      <FormNotice message={state?.ok ? state.message : null} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}
