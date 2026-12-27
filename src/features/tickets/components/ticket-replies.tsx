"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { logTicketReplyAction } from "../actions";
import { TICKET_CHANNEL_LABELS, TICKET_CHANNELS, type TicketChannel } from "../model";

export type ShownReply = { id: string; channel: TicketChannel; body: string | null; byName: string | null; at: string };

/**
 * Owner (938) ב: the replies given to the customer, and the form that logs one. The first reply logged is the ticket's
 * first response (the database stamps it); nothing is sent from here.
 */
export function TicketReplies({ orgId, ticketId, replies, editable }: { orgId: string; ticketId: string; replies: ShownReply[]; editable: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(logTicketReplyAction.bind(null, orgId, ticketId), null);
  const failed = state && !state.ok ? state : null;
  const errors = failed?.fieldErrors ?? {};
  return (
    <div className="space-y-4">
      {editable ? (
        <form action={formAction} className="space-y-3" noValidate key={state?.ok ? replies.length : "form"}>
          <FormError message={failed?.message ?? null} />
          <FormNotice message={state?.ok ? (state.message ?? null) : null} />
          <SelectField label="איך עניתם" name="channel" defaultValue={failed?.values?.channel || "phone"} error={errors.channel}>
            {TICKET_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {TICKET_CHANNEL_LABELS[c]}
              </option>
            ))}
          </SelectField>
          <TextareaField label="מה נאמר (לא חובה)" name="body" maxLength={5000} rows={3} defaultValue={failed?.values?.body ?? ""} error={errors.body} />
          <SubmitButton size="sm">רישום תשובה</SubmitButton>
        </form>
      ) : null}
      {replies.length === 0 ? (
        <p className="text-sm text-ink-soft">עוד לא נרשמה תשובה ללקוח.</p>
      ) : (
        <ul className="divide-y divide-line">
          {replies.map((r) => (
            <li key={r.id} className="space-y-1 py-3 text-sm">
              <p className="text-ink-soft">{[TICKET_CHANNEL_LABELS[r.channel], r.byName, r.at].filter(Boolean).join(" · ")}</p>
              {r.body ? <p className="whitespace-pre-line text-ink">{r.body}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
