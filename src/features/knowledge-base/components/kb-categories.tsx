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

import { addKbCategoryAction, deleteKbCategoryAction, setKbCategoryActiveAction } from "../actions";

type Category = { id: string; name: string; isActive: boolean };

/** TKT-04: the knowledge base's categories, managed by its writers. */
export function KbCategories({ orgId, categories }: { orgId: string; categories: Category[] }) {
  const router = useRouter();
  const [state, formAction] = useActionState<FormState, FormData>(addKbCategoryAction.bind(null, orgId), null);
  const failed = state && !state.ok ? state : null;
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle(category: Category) {
    setError(null);
    startTransition(async () => {
      const result = await setKbCategoryActiveAction(orgId, category.id, !category.isActive);
      if (!result.ok) setError(result.message);
      else router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <FormError message={error} />
      <ul className="divide-y divide-line">
        {categories.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="flex items-center gap-2">
              <span className="text-ink">{c.name}</span>
              {!c.isActive ? <Badge tone="warning">מוסתרת</Badge> : null}
            </span>
            <span className="flex flex-wrap gap-2">
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => toggle(c)}>
                {c.isActive ? "הסתרה" : "החזרה לרשימה"}
              </Button>
              <ConfirmButton
                title={`למחוק את הקטגוריה "${c.name}"?`}
                description="מאמרים שהיו בה יישארו בלי קטגוריה."
                confirmLabel="מחיקה"
                action={() => deleteKbCategoryAction(orgId, c.id)}
                onDone={() => router.refresh()}
              >
                מחיקה
              </ConfirmButton>
            </span>
          </li>
        ))}
      </ul>
      <form action={formAction} className="flex flex-wrap items-end gap-2" noValidate>
        <TextField label="קטגוריה חדשה" name="name" required maxLength={60} autoComplete="off" error={failed?.fieldErrors?.name} className="min-w-0 flex-1" />
        <SubmitButton size="sm">הוספה</SubmitButton>
        <FormError message={failed?.message ?? null} className="w-full" />
        <FormNotice message={state?.ok ? (state.message ?? null) : null} className="w-full" />
      </form>
    </div>
  );
}
