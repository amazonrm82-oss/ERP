"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, TextField } from "@/components/ui/field";
import { SearchPicker } from "@/components/ui/search-picker";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import { FormGuard } from "@/components/ui/unsaved-changes";
import type { FormState } from "@/lib/action-result";

import { removeCustomerPriceAction, searchCustomerPriceProductsAction, setCustomerPriceAction } from "../actions";
import { CUSTOMER_PRICE_NOTE_MAX, type CustomerSubject } from "../schema";

export type CustomerPriceInitial = {
  productId: string;
  productName: string;
  price: string;
  includesVat: boolean;
  validFrom: string;
  validTo: string;
  note: string;
};

function PriceForm({
  orgId,
  subject,
  initial,
  businessIncludesVat,
  onDone,
  onCancel,
}: {
  orgId: string;
  subject: CustomerSubject;
  initial: CustomerPriceInitial | null;
  businessIncludesVat: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const action = setCustomerPriceAction.bind(null, orgId, subject);
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await action(prev, formData);
    if (result?.ok) {
      toast(result.message ?? "המחיר המיוחד נשמר.");
      onDone();
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const typed = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <p className="text-md">
        מחיר מיוחד גובר על המחירון של הלקוח. הוא נכנס לשורת מוצר כשמשאירים את המחיר ריק. מחיר נמוך מהמחיר במוצר נבדק בכללי האישור כמו הנחה.
      </p>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      {initial ? (
        <>
          <input type="hidden" name="product_id" value={initial.productId} />
          <p className="text-md">
            מוצר: <bdi className="font-semibold">{initial.productName}</bdi>
          </p>
        </>
      ) : (
        <SearchPicker
          label="מוצר"
          name="product_id"
          required
          initial={typed?.product_id && typed.product_id__label ? { id: typed.product_id, label: typed.product_id__label } : null}
          placeholder="הקלידו שם, מק״ט או ברקוד"
          search={(query) => searchCustomerPriceProductsAction(orgId, query)}
          error={errors.product_id}
        />
      )}
      <TextField
        label="מחיר (₪)"
        name="price_agorot"
        required
        dir="ltr"
        inputMode="decimal"
        autoComplete="off"
        className="sm:max-w-64"
        defaultValue={typed?.price_agorot ?? initial?.price ?? ""}
        error={errors.price_agorot}
      />
      <Checkbox
        label='המחיר כולל מע"מ'
        name="price_includes_vat"
        hint='למוצר שלא חייב במע"מ המחיר הוא המחיר הסופי.'
        defaultChecked={typed ? typed.price_includes_vat === "on" : (initial?.includesVat ?? businessIncludesVat)}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="בתוקף מתאריך" name="valid_from" type="date" defaultValue={typed?.valid_from ?? initial?.validFrom ?? ""} error={errors.valid_from} />
        <TextField label="בתוקף עד תאריך" name="valid_to" type="date" defaultValue={typed?.valid_to ?? initial?.validTo ?? ""} error={errors.valid_to} />
      </div>
      <TextField
        label="הערה"
        name="note"
        maxLength={CUSTOMER_PRICE_NOTE_MAX}
        autoComplete="off"
        defaultValue={typed?.note ?? initial?.note ?? ""}
        error={errors.note}
      />
      <div className="flex flex-wrap gap-2 pt-1">
        <SubmitButton pendingText="שומרים…">שמירה</SubmitButton>
        <Button variant="ghost" onClick={onCancel}>
          ביטול
        </Button>
      </div>
    </form>
  );
}

/** PL-04: "מחיר מיוחד" (new) or "עריכה" (an existing special price), in a sheet. */
export function CustomerPriceButton({
  orgId,
  subject,
  initial,
  businessIncludesVat,
}: {
  orgId: string;
  subject: CustomerSubject;
  initial: CustomerPriceInitial | null;
  businessIncludesVat: boolean;
}) {
  const [open, setOpen] = useState(false);
  const title = initial ? "עריכת מחיר מיוחד" : "מחיר מיוחד למוצר";
  return (
    <>
      <Button variant={initial ? "ghost" : "secondary"} size="sm" onClick={() => setOpen(true)}>
        {initial ? "עריכה" : "מחיר מיוחד"}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} variant="sheet">
        {open ? (
          <PriceForm
            orgId={orgId}
            subject={subject}
            initial={initial}
            businessIncludesVat={businessIncludesVat}
            onDone={() => setOpen(false)}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </Dialog>
    </>
  );
}

export function RemoveCustomerPriceButton({ orgId, subject, priceId, productName }: { orgId: string; subject: CustomerSubject; priceId: string; productName: string }) {
  return (
    <ConfirmButton
      variant="danger-ghost"
      size="sm"
      title="להסיר את המחיר המיוחד?"
      description={`שורות חדשות של ${productName} ללקוח יקבלו שוב את המחיר מהמחירון או מהמוצר. מסמכים קיימים לא משתנים.`}
      confirmLabel="הסרה"
      action={removeCustomerPriceAction.bind(null, orgId, subject, priceId)}
    >
      הסרה
    </ConfirmButton>
  );
}
