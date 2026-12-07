"use client";

import { useActionState, useState } from "react";

import { ActionButton } from "@/components/action-button";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Input, Label, SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatDate } from "@/lib/format";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addRecordShareAction, removeRecordShareAction } from "../actions";
import { SHARE_LEVEL_LABELS, SHARE_LEVELS, type RecordShare, type ShareKind } from "../model";

type Props = {
  orgId: string;
  kind: ShareKind;
  recordId: string;
  shares: RecordShare[];
  // active members the record may be shared with (not the caller); empty when the caller may not share
  members: { userId: string; name: string; viewer: boolean }[];
  canShare: boolean;
  inPlan: boolean;
};

/**
 * REC-12: "שיתוף" on a record page. Owners, admins and team managers share the record with a member as a viewer or an
 * editor (an editor edits only: no deleting and no change of owner), optionally until a day.
 */
export function ShareDialog({ orgId, kind, recordId, shares, members, canShare, inPlan }: Props) {
  const [open, setOpen] = useState(false);
  const [state, dispatch, pending] = useActionState<FormState, FormData>(addRecordShareAction.bind(null, orgId, kind, recordId), null);
  const shared = new Set(shares.map((s) => s.userId));
  const choices = members.filter((m) => !shared.has(m.userId));

  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        שיתוף{shares.length > 0 ? ` (${shares.length})` : ""}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="שיתוף הרשומה" description="שיתוף נותן למשתמש גישה לרשומה הזאת בלבד, מעבר למה שהתפקיד שלו נותן.">
        <div className="space-y-4">
          {shares.length === 0 ? (
            <p className="text-sm text-ink-soft">הרשומה לא משותפת עם אף אחד.</p>
          ) : (
            <ul className="divide-y divide-line">
              {shares.map((share) => (
                <li key={share.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span>
                    {share.name} · {share.level === "edit" ? "עריכה" : "צפייה"}
                    {share.endsOn ? ` · עד ${formatDate(`${share.endsOn}T12:00:00Z`)}` : ""}
                  </span>
                  {canShare ? (
                    <ActionButton action={removeRecordShareAction.bind(null, orgId, kind, recordId, share.id)} pendingText="מסירים…" variant="ghost" srLabel={share.name}>
                      הסרה
                    </ActionButton>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {canShare && !inPlan ? <p className="text-sm text-ink-soft">שיתוף רשומות כלול מחבילת Pro. בלי החבילה שיתופים לא פועלים, ואפשר רק להסיר אותם.</p> : null}
          {canShare && inPlan && choices.length > 0 ? (
            <form onSubmit={submitWith(dispatch)} className="space-y-3" noValidate>
              <SelectField label="עם מי" name="user_id" required>
                {choices.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </SelectField>
              <SelectField label="מה מותר" name="level" defaultValue="view" hint="בצפייה אי אפשר לשנות את פרטי הרשומה, אבל אפשר להוסיף הערות, לתעד שיחות, להעלות קבצים ולפתוח משימות עליה.">
                {SHARE_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {SHARE_LEVEL_LABELS[level]}
                  </option>
                ))}
              </SelectField>
              <p className="text-sm text-ink-soft">בעריכה אפשר להוסיף ולהסיר שורות ופרטים, כמו שורות עסקה, טלפונים, קישורים לחברות וטיוטות של הצעות והזמנות, אבל אי אפשר למחוק את הרשומה עצמה.</p>
              <div className="space-y-1">
                <Label htmlFor={`share-ends-${recordId}`}>עד תאריך (לא חובה)</Label>
                <Input id={`share-ends-${recordId}`} type="date" name="ends_on" dir="ltr" className="w-44" />
              </div>
              <FormError message={state && !state.ok ? state.message : null} />
              <SubmitButton pending={pending} pendingText="משתפים…">
                שיתוף
              </SubmitButton>
            </form>
          ) : null}
          {/* outside the form: sharing with the last member hides the form, and the saved line must still show */}
          <FormNotice message={state?.ok ? state.message : null} />
        </div>
      </Dialog>
    </>
  );
}
