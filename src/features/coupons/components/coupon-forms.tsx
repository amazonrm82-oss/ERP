"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import { FormGuard } from "@/components/ui/unsaved-changes";
import type { FormState } from "@/lib/action-result";

import { deleteCouponAction, saveCouponAction, setCouponActiveAction } from "../actions";
import { COUPON_NAME_MAX, COUPON_NOTE_MAX } from "../schema";

export type CouponInitial = {
  id: string;
  code: string;
  name: string;
  kind: "percent" | "amount";
  value: string;
  validFrom: string;
  validTo: string;
  maxUses: string;
  isActive: boolean;
  note: string;
};

function CouponForm({ orgId, initial, onDone, onCancel }: { orgId: string; initial: CouponInitial | null; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const action = saveCouponAction.bind(null, orgId, initial?.id ?? null);
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await action(prev, formData);
    if (result?.ok) {
      toast(result.message ?? "נשמר.");
      onDone();
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const typed = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  const [kind, setKind] = useState<string>(typed?.kind ?? initial?.kind ?? "percent");
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      {initial ? (
        <>
          <input type="hidden" name="code" value={initial.code} />
          <p className="text-md">
            קוד: <span dir="ltr" className="font-semibold">{initial.code}</span>
          </p>
        </>
      ) : (
        <TextField
          label="קוד"
          name="code"
          required
          dir="ltr"
          autoComplete="off"
          maxLength={40}
          hint="אותיות באנגלית, ספרות, מקף או קו תחתון. הקוד לא משתנה אחרי השמירה."
          defaultValue={typed?.code ?? ""}
          error={errors.code}
        />
      )}
      <TextField label="שם" name="name" required maxLength={COUPON_NAME_MAX} defaultValue={typed?.name ?? initial?.name ?? ""} error={errors.name} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="סוג ההנחה" name="kind" value={kind} onChange={(event) => setKind(event.target.value)} error={errors.kind}>
          <option value="percent">אחוז מהמסמך</option>
          <option value="amount">סכום קבוע</option>
        </SelectField>
        <TextField
          label={kind === "percent" ? "אחוז הנחה" : "סכום הנחה (₪)"}
          name="value"
          required
          dir="ltr"
          inputMode="decimal"
          autoComplete="off"
          defaultValue={typed?.value ?? initial?.value ?? ""}
          error={errors.value}
        />
        <TextField label="בתוקף מתאריך" name="valid_from" type="date" defaultValue={typed?.valid_from ?? initial?.validFrom ?? ""} error={errors.valid_from} />
        <TextField label="בתוקף עד תאריך" name="valid_to" type="date" defaultValue={typed?.valid_to ?? initial?.validTo ?? ""} error={errors.valid_to} />
        <TextField
          label="מספר שימושים מרבי"
          name="max_uses"
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          hint="ריק: בלי הגבלה. שימוש = מסמך שנשלח (טיוטה לא נספרת), לא בוטל ונושא את הקופון."
          defaultValue={typed?.max_uses ?? initial?.maxUses ?? ""}
          error={errors.max_uses}
        />
      </div>
      <Checkbox label="פעיל" name="is_active" defaultChecked={typed ? typed.is_active === "on" : (initial?.isActive ?? true)} />
      <TextField label="הערה" name="note" maxLength={COUPON_NOTE_MAX} autoComplete="off" defaultValue={typed?.note ?? initial?.note ?? ""} error={errors.note} />
      <div className="flex flex-wrap gap-2 pt-1">
        <SubmitButton pendingText="שומרים…">שמירה</SubmitButton>
        <Button variant="ghost" onClick={onCancel}>
          ביטול
        </Button>
      </div>
    </form>
  );
}

/** DSC-03: "קופון חדש" or "עריכה", in a sheet. */
export function CouponButton({ orgId, initial }: { orgId: string; initial: CouponInitial | null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={initial ? "ghost" : "primary"} size="sm" onClick={() => setOpen(true)}>
        {initial ? "עריכה" : "קופון חדש"}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={initial ? "עריכת קופון" : "קופון חדש"} variant="sheet">
        {open ? <CouponForm orgId={orgId} initial={initial} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} /> : null}
      </Dialog>
    </>
  );
}

export function CouponActiveButton({ orgId, id, active }: { orgId: string; id: string; active: boolean }) {
  return (
    <ConfirmButton
      variant="secondary"
      title={active ? "לכבות את הקופון?" : "להפעיל את הקופון?"}
      description={active ? "אי אפשר יהיה להחיל אותו על מסמכים חדשים. מסמכים שכבר נושאים אותו לא משתנים." : "אפשר יהיה להחיל אותו שוב."}
      confirmLabel={active ? "כיבוי" : "הפעלה"}
      action={setCouponActiveAction.bind(null, orgId, id, !active)}
    >
      {active ? "כיבוי" : "הפעלה"}
    </ConfirmButton>
  );
}

export function DeleteCouponButton({ orgId, id }: { orgId: string; id: string }) {
  return (
    <ConfirmButton title="למחוק את הקופון?" description="קופון שכבר נמצא במסמכים לא נמחק; אפשר לכבות אותו." confirmLabel="מחיקה" action={deleteCouponAction.bind(null, orgId, id)}>
      מחיקה
    </ConfirmButton>
  );
}
