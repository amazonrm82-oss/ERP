"use client";

import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";

import { markDoNotCallAction, unmarkDoNotCallAction } from "../actions";
import {
  DO_NOT_CALL_LABEL,
  DO_NOT_CALL_REASON_LABELS,
  DO_NOT_CALL_REASONS,
  DO_NOT_CALL_REMOVED_REASON_LABELS,
  DO_NOT_CALL_REMOVED_REASONS,
  type DoNotCallKind,
} from "../model";

type Props = {
  orgId: string;
  kind: DoNotCallKind;
  id: string;
  marked: boolean;
  // whoever may edit the record marks; owners and admins unmark (the database decides again)
  canMark: boolean;
  canUnmark: boolean;
};

/** CNS-12: the "אל תתקשר" mark of the record's phone on its page: shown to every reader, set and removed from here. */
export function DoNotCallControl({ orgId, kind, id, marked, canMark, canUnmark }: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>(marked ? DO_NOT_CALL_REMOVED_REASONS[0] : DO_NOT_CALL_REASONS[0]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!marked && !canMark) return null;

  function openDialog() {
    setError(null);
    setReason(marked ? DO_NOT_CALL_REMOVED_REASONS[0] : DO_NOT_CALL_REASONS[0]);
    setOpen(true);
  }

  function save() {
    setError(null);
    startTransition(async () => {
      if (marked) {
        const result = await unmarkDoNotCallAction(orgId, kind, id, reason);
        if (!result.ok) return setError(result.message);
        setNotice(result.data?.stillListed ? "המספר עדיין חסום לשיחות ברשימת החסימה של העסק (כל הערוצים). אפשר לשנות זאת בהגדרות, ברשימת החסימה." : null);
      } else {
        const result = await markDoNotCallAction(orgId, kind, id, reason);
        if (!result.ok) return setError(result.message);
        setNotice(null);
      }
      setOpen(false);
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {marked ? <Badge tone="danger">{DO_NOT_CALL_LABEL}</Badge> : null}
      {marked && canUnmark ? (
        <Button variant="ghost" size="sm" onClick={openDialog}>
          הסרת הסימון
        </Button>
      ) : null}
      {marked && !canUnmark ? <span className="text-ink-soft">רק בעלים ומנהלי מערכת מסירים את הסימון.</span> : null}
      {!marked && canMark ? (
        <Button variant="ghost" size="sm" onClick={openDialog}>
          סימון &quot;{DO_NOT_CALL_LABEL}&quot;
        </Button>
      ) : null}
      {notice ? (
        <p role="status" className="basis-full text-ink-soft">
          {notice}
        </p>
      ) : null}
      <Dialog
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title={marked ? "הסרת הסימון 'אל תתקשר'" : "סימון הטלפון 'אל תתקשר'"}
        description={
          marked
            ? "אחרי ההסרה אפשר יהיה שוב להתקשר למספר בלחיצה אחת."
            : // DRAFT wording
              "בכל העסק, כפתורי החיוג למספר הזה ישאלו לפני כל שיחה. שום הודעה או שליחה לא נחסמת בגלל הסימון."
        }
        footer={
          <>
            <Button variant="secondary" autoFocus onClick={() => setOpen(false)} disabled={pending}>
              ביטול
            </Button>
            <Button variant={marked ? "primary" : "danger"} onClick={save} loading={pending}>
              {marked ? "הסרת הסימון" : "סימון"}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {error ? <FormError message={error} /> : null}
          <SelectField label="סיבה" name="reason" value={reason} onChange={(event) => setReason(event.target.value)}>
            {(marked ? DO_NOT_CALL_REMOVED_REASONS : DO_NOT_CALL_REASONS).map((value) => (
              <option key={value} value={value}>
                {marked
                  ? DO_NOT_CALL_REMOVED_REASON_LABELS[value as (typeof DO_NOT_CALL_REMOVED_REASONS)[number]]
                  : DO_NOT_CALL_REASON_LABELS[value as (typeof DO_NOT_CALL_REASONS)[number]]}
              </option>
            ))}
          </SelectField>
        </div>
      </Dialog>
    </div>
  );
}
