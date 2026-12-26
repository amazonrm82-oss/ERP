"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { waiveMeetingPolicyAction } from "../actions";

/**
 * PKG-04: one line of what the cancellation policy did to a meeting, and for owners, admins and managers a waive with a reason
 * (the entry goes back, the fee task is cancelled). The database judges the right again.
 */
export function MeetingPolicyLine({ orgId, eventId, text, waived, waiveReason, canWaive, meetingPath }: {
  orgId: string;
  eventId: string;
  text: string;
  waived: boolean;
  waiveReason: string | null;
  canWaive: boolean;
  meetingPath: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, formAction] = useActionState<FormState, FormData>(waiveMeetingPolicyAction.bind(null, orgId, eventId, meetingPath), null);
  const failure = state && !state.ok ? state : null;
  return (
    <div className="space-y-1.5 rounded-md bg-canvas px-3 py-2 text-sm">
      <p>{waived ? <s>{text}</s> : text}</p>
      {waived ? <p className="text-ink-soft">בוטל לפגישה הזאת{waiveReason ? `: ${waiveReason}` : ""}.</p> : null}
      {!waived && canWaive && !state?.ok ? (
        open ? (
          <form action={formAction} noValidate className="space-y-2">
            <TextField label="למה מוותרים?" name="reason" maxLength={500} autoComplete="off" error={failure?.fieldErrors?.reason} defaultValue={failure?.values?.reason ?? ""} />
            <FormError message={failure?.message} />
            <div className="flex flex-wrap gap-2">
              <SubmitButton size="sm">ויתור על המדיניות</SubmitButton>
              <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
                ביטול
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            ויתור על המדיניות
          </Button>
        )
      ) : null}
      {state?.ok ? <p className="text-ink-soft">{state.message}</p> : null}
    </div>
  );
}
