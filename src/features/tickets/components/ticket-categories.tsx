"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addTicketCategoryAction, deleteTicketCategoryAction, renameTicketCategoryAction, setTicketCategoryActiveAction } from "../actions";

type Category = { id: string; name: string; isActive: boolean };

function CategoryRow({ orgId, category, editable }: { orgId: string; category: Category; editable: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  function rename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await renameTicketCategoryAction(orgId, category.id, null, formData);
      if (result && !result.ok) {
        setNameError(result.fieldErrors?.name);
        setError(result.fieldErrors?.name ? null : result.message);
        return;
      }
      setNameError(undefined);
      setEditing(false);
      router.refresh();
    });
  }

  function toggle() {
    setError(null);
    startTransition(async () => {
      const result = await setTicketCategoryActiveAction(orgId, category.id, !category.isActive);
      if (!result.ok) setError(result.message);
      else router.refresh();
    });
  }

  return (
    <li className="space-y-2 py-3">
      {editing && editable ? (
        <form onSubmit={rename} className="flex flex-wrap items-end gap-2" noValidate>
          <TextField label="שם הקטגוריה" name="name" required maxLength={60} defaultValue={category.name} error={nameError} className="min-w-0 flex-1" />
          <SubmitButton size="sm" pending={pending}>
            שמירה
          </SubmitButton>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            ביטול
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{category.name}</span>
            {!category.isActive ? <Badge tone="warning">מוסתרת</Badge> : null}
          </p>
          {editable ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                שינוי שם
              </Button>
              <Button variant="ghost" size="sm" disabled={pending} onClick={toggle}>
                {category.isActive ? "הסתרה" : "החזרה לרשימה"}
              </Button>
              <ConfirmButton
                title={`למחוק את הקטגוריה "${category.name}"?`}
                description="פניות שהיו בקטגוריה הזו יישארו בלי קטגוריה."
                confirmLabel="מחיקה"
                action={() => deleteTicketCategoryAction(orgId, category.id)}
                onDone={() => router.refresh()}
              >
                מחיקה
              </ConfirmButton>
            </div>
          ) : null}
        </div>
      )}
      <FormError message={error} />
    </li>
  );
}

/** TKT-01: the business's ticket categories (a managed list; owners and admins change it). */
export function TicketCategories({ orgId, categories, editable }: { orgId: string; categories: Category[]; editable: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(addTicketCategoryAction.bind(null, orgId), null);
  const failed = state && !state.ok ? state : null;
  return (
    <div className="space-y-3">
      {categories.length === 0 ? <p className="text-sm text-ink-soft">אין קטגוריות.</p> : (
        <ul className="divide-y divide-line">
          {categories.map((c) => (
            <CategoryRow key={c.id} orgId={orgId} category={c} editable={editable} />
          ))}
        </ul>
      )}
      {editable ? (
        <form action={formAction} className="flex flex-wrap items-end gap-2">
          <TextField label="קטגוריה חדשה" name="name" required maxLength={60} autoComplete="off" error={failed?.fieldErrors?.name} className="min-w-0 flex-1" />
          <SubmitButton size="sm">הוספה</SubmitButton>
          <FormError message={failed?.message ?? null} className="w-full" />
          <FormNotice message={state?.ok ? (state.message ?? null) : null} className="w-full" />
        </form>
      ) : null}
    </div>
  );
}
