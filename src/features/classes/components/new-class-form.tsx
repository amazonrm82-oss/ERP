"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createClassAction } from "../actions";
import { CAPACITY_MAX, CAPACITY_MIN, CLASS_WEEKS_MAX } from "../schema";

/** PKG-05: a new class (a meeting with a capacity). */
export function NewClassForm({ orgId, today, types }: { orgId: string; today: string; types: Array<{ id: string; name: string }> }) {
  const [state, formAction] = useActionState<FormState, FormData>(createClassAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const v = failure?.values;
  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="new-class-title">
        <CardHeader id="new-class-title" title="שיעור חדש" />
        <CardBody className="space-y-4">
          <TextField label="שם השיעור" name="title" maxLength={200} defaultValue={v?.title ?? ""} error={errors.title} />
          <SelectField label="סוג פגישה" name="meeting_type_id" className="max-w-md" defaultValue={v?.meeting_type_id ?? ""} hint="כרטיסייה שמתאימה לסוג הזה מורידה כניסה כשמסמנים שמשתתף הגיע." error={errors.meeting_type_id}>
            <option value="">בלי סוג</option>
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </SelectField>
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField label="תאריך" name="date" type="date" dir="ltr" min={today} defaultValue={v?.date ?? today} error={errors.date} />
            <TextField label="שעת התחלה" name="start_time" type="time" dir="ltr" defaultValue={v?.start_time ?? "18:00"} error={errors.start_time} />
            <TextField label="שעת סיום" name="end_time" type="time" dir="ltr" defaultValue={v?.end_time ?? "19:00"} error={errors.end_time} />
          </div>
          <TextField
            label="מספר משתתפים מרבי"
            name="capacity"
            type="number"
            inputMode="numeric"
            min={CAPACITY_MIN}
            max={CAPACITY_MAX}
            step={1}
            dir="ltr"
            className="max-w-40"
            hint={`בין ${CAPACITY_MIN} ל-${CAPACITY_MAX}. מי שנרשם אחרי שהשיעור מלא נכנס לרשימת המתנה.`}
            defaultValue={v?.capacity ?? "10"}
            error={errors.capacity}
          />
          <TextField
            label="מספר מפגשים שבועיים"
            name="weeks"
            type="number"
            inputMode="numeric"
            min={1}
            max={CLASS_WEEKS_MAX}
            step={1}
            dir="ltr"
            className="max-w-40"
            hint="1 = מפגש אחד. יותר מ-1 יוצר מפגש בכל שבוע באותו יום ושעה, עם אותו מספר מקומות. אפשר לשנות כל מפגש בנפרד."
            defaultValue={v?.weeks ?? "1"}
            error={errors.weeks}
          />
          <TextField label="מיקום (לא חובה)" name="location" maxLength={500} defaultValue={v?.location ?? ""} error={errors.location} />
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          <SubmitButton>יצירת השיעור</SubmitButton>
        </CardBody>
      </Card>
    </form>
  );
}
