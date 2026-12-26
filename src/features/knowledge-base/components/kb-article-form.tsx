"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import type { FormState } from "@/lib/action-result";

import { createKbArticleAction, updateKbArticleAction } from "../actions";

type Props = {
  orgId: string;
  articleId: string | null;
  initial: { title: string; body: string; category_id: string; is_published: boolean };
  categories: Array<{ id: string; name: string; isActive: boolean }>;
};

/** TKT-04: a new article, or changing one. */
export function KbArticleForm({ orgId, articleId, initial, categories }: Props) {
  const action = articleId ? updateKbArticleAction.bind(null, orgId, articleId) : createKbArticleAction.bind(null, orgId);
  const [state, formAction] = useActionState<FormState, FormData>(action, null);
  const failed = state && !state.ok ? state : null;
  const values = failed?.values;
  const errors = failed?.fieldErrors ?? {};
  const shown = categories.filter((c) => c.isActive || c.id === initial.category_id);
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failed?.message ?? null} />
      <TextField label="כותרת" name="title" required maxLength={200} autoComplete="off" defaultValue={values?.title ?? initial.title} error={errors.title} />
      <SelectField label="קטגוריה" name="category_id" defaultValue={values?.category_id ?? initial.category_id} error={errors.category_id}>
        <option value="">בלי קטגוריה</option>
        {shown.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </SelectField>
      <TextareaField
        label="תוכן"
        name="body"
        required
        maxLength={20000}
        rows={14}
        defaultValue={values?.body ?? initial.body}
        error={errors.body}
        hint="אפשר להדגיש עם **כוכביות** ולכתוב רשימות עם מקף בתחילת שורה."
      />
      <Checkbox
        label="פורסם לצוות"
        name="is_published"
        defaultChecked={values ? values.is_published === "on" : initial.is_published}
        hint="מאמר שלא פורסם נראה רק לבעלים, למנהלי מערכת ולמנהלים."
      />
      <SubmitButton>{articleId ? "שמירה" : "שמירת המאמר"}</SubmitButton>
    </form>
  );
}
