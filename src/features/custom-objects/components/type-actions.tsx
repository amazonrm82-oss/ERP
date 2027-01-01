"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";

import { deleteCustomObjectTypeAction, setCustomObjectTypeActiveAction } from "../actions";

type Props = { orgId: string; typeId: string; plural: string; active: boolean };

/** FLD-13: switch a type on or off, or remove a type that has no records. */
export function CustomObjectTypeActions({ orgId, typeId, plural, active }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toggle = () =>
    startTransition(async () => {
      const result = await setCustomObjectTypeActiveAction(orgId, typeId, !active);
      setError(result.ok ? null : result.message);
      if (result.ok) router.refresh();
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" size="sm" onClick={toggle} loading={pending}>
        {active ? "כיבוי" : "הפעלה"}
      </Button>
      <ConfirmButton
        title={`למחוק את "${plural}"?`}
        description="אפשר למחוק רק סוג שאין בו רשומות. השדות שלו יימחקו יחד איתו."
        confirmLabel="מחיקה"
        action={() => deleteCustomObjectTypeAction(orgId, typeId)}
        onDone={() => router.refresh()}
      >
        מחיקה
      </ConfirmButton>
      <FormError message={error} />
    </div>
  );
}
