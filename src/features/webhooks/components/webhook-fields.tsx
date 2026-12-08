"use client";

import { FormError } from "@/components/ui/feedback";
import { Checkbox, TextField } from "@/components/ui/field";

import { WEBHOOK_EVENT_LABELS, WEBHOOK_EVENTS, WEBHOOK_NAME_MAX, type WebhookEvent } from "../model";

type Props = {
  name?: string;
  url?: string;
  events?: readonly WebhookEvent[];
  errors?: Record<string, string | undefined>;
};

/** API-04: the three values of a webhook (name, https address, events), shared by the new form and the edit window. */
export function WebhookFields({ name, url, events, errors }: Props) {
  const picked = new Set<string>(events ?? ["lead.created"]);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="שם" name="name" defaultValue={name} maxLength={WEBHOOK_NAME_MAX} required hint="למשל: מערכת הדיוור" error={errors?.name} />
        <TextField
          label="כתובת (https)"
          name="url"
          type="url"
          dir="ltr"
          defaultValue={url}
          required
          hint="כתובת ציבורית בלבד. לא עוקבים אחרי הפניות"
          error={errors?.url}
        />
      </div>
      <fieldset>
        <legend className="mb-2 text-md font-medium text-ink">אירועים שיישלחו</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {WEBHOOK_EVENTS.map((event) => (
            <Checkbox key={event} name="events" value={event} label={WEBHOOK_EVENT_LABELS[event]} defaultChecked={picked.has(event)} />
          ))}
        </div>
        <FormError message={errors?.events} />
      </fieldset>
    </div>
  );
}
