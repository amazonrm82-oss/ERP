"use client";

import { useActionState, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { Checkbox, Input, Label, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createApiKeyAction, type CreatedKey } from "../actions";
import { API_KEY_EXPIRY_DAYS, API_KEY_EXPIRY_LABELS, API_KEY_NAME_MAX, API_KEY_OBJECT_LABELS, API_KEY_OBJECTS } from "../model";

/**
 * API-01: a new key of the caller's own (owner question 639 is open); the token is shown once, right after it is made
 * (only its hash is kept). "שמרתי, סיום" remounts the form, so the token leaves the page's state.
 */
export function NewApiKeyForm({ orgId }: { orgId: string }) {
  const [round, setRound] = useState(0);
  return <KeyForm key={round} orgId={orgId} onDone={() => setRound((n) => n + 1)} />;
}

function KeyForm({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const [state, dispatch, pending] = useActionState<FormState<CreatedKey>, FormData>(createApiKeyAction.bind(null, orgId), null);
  const [copied, setCopied] = useState<"token" | "id" | null>(null);
  const [copyError, setCopyError] = useState(false);
  const tokenId = useId();
  const keyIdId = useId();
  const failure = state && !state.ok ? state : null;
  const created = state && state.ok && state.data ? state.data : null;

  async function copy(text: string, what: "token" | "id") {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  if (created) {
    return (
      <div className="space-y-3 rounded-md border border-line p-4">
        <Label htmlFor={tokenId}>המפתח החדש</Label>
        <Input id={tokenId} dir="ltr" readOnly value={created.token} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
        <p className="text-md text-ink">
          העתיקו את המפתח ושמרו אותו במקום בטוח עכשיו: הוא לא יוצג שוב. מי שמחזיק את המפתח יוכל לגשת לנתוני העסק לפי ההרשאות שבחרתם.
        </p>
        <Label htmlFor={keyIdId}>מזהה המפתח (לא סודי)</Label>
        <Input id={keyIdId} dir="ltr" readOnly value={created.id} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
        <p className="text-md text-ink-soft">
          webhooks ששינויים שנעשו במפתח הזה גרמו להם נושאים את המזהה הזה ב-data.api_key_id, כדי שתוכלו להתעלם מהם. המזהה מופיע גם ברשימת המפתחות.
        </p>
        <FormError message={copyError ? "ההעתקה לא הצליחה. סמנו את הטקסט והעתיקו ידנית." : null} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => void copy(created.token, "token")}>
            {copied === "token" ? "הועתק" : "העתקת המפתח"}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void copy(created.id, "id")}>
            {copied === "id" ? "הועתק" : "העתקת המזהה"}
          </Button>
          <Button size="sm" variant="ghost" onClick={onDone}>
            שמרתי, סיום
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submitWith(dispatch)} className="space-y-4" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="שם המפתח" name="name" maxLength={API_KEY_NAME_MAX} required hint="למשל: חיבור לאתר. המפתח שלכם ופועל בהרשאות שלכם" error={failure?.fieldErrors?.name} />
        <SelectField label="הרשאה" name="access" defaultValue="read">
          <option value="read">קריאה בלבד</option>
          <option value="write">קריאה וכתיבה</option>
        </SelectField>
        <SelectField label="תוקף" name="expires" defaultValue="365">
          {API_KEY_EXPIRY_DAYS.map((days) => (
            <option key={days} value={String(days)}>
              {API_KEY_EXPIRY_LABELS[days]}
            </option>
          ))}
        </SelectField>
      </div>
      <fieldset>
        <legend className="mb-2 text-md font-medium text-ink">סוגי רשומות שהמפתח יוכל לגשת אליהם</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {API_KEY_OBJECTS.map((object) => (
            <Checkbox key={object} name="objects" value={object} label={API_KEY_OBJECT_LABELS[object]} defaultChecked={object === "lead"} />
          ))}
        </div>
        <FormError message={failure?.fieldErrors?.objects} />
      </fieldset>
      <SubmitButton pending={pending} pendingText="יוצרים…">
        יצירת מפתח
      </SubmitButton>
      <FormError message={failure?.fieldErrors?.name || failure?.fieldErrors?.objects ? null : failure?.message} />
    </form>
  );
}
