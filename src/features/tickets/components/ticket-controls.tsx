"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";

import { deleteTicketAction, purgeTicketAction, restoreTicketAction, setTicketStatusAction } from "../actions";
import type { TicketStatus } from "../model";

const NEXT_STEPS: Record<TicketStatus, Array<{ status: TicketStatus; label: string }>> = {
  new: [
    { status: "open", label: "התחלת טיפול" },
    { status: "resolved", label: "סימון כנפתרה" },
  ],
  open: [
    { status: "waiting", label: "ממתינה ללקוח" },
    { status: "resolved", label: "סימון כנפתרה" },
  ],
  waiting: [
    { status: "open", label: "חזרה לטיפול" },
    { status: "resolved", label: "סימון כנפתרה" },
  ],
  resolved: [
    { status: "closed", label: "סגירה" },
    { status: "open", label: "פתיחה מחדש" },
  ],
  closed: [{ status: "open", label: "פתיחה מחדש" }],
};

/** TKT-01: the quick status moves of a ticket. Owner (938) ב: the first response is the first reply logged, not a move. */
export function TicketStatusButtons({ orgId, ticketId, status, canDelete }: { orgId: string; ticketId: string; status: TicketStatus; canDelete: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function move(next: TicketStatus) {
    setError(null);
    startTransition(async () => {
      const result = await setTicketStatusAction(orgId, ticketId, next);
      if (!result.ok) setError(result.message);
      else router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        {NEXT_STEPS[status].map((step, index) => (
          <Button key={step.status} variant={index === 0 ? "primary" : "secondary"} size="sm" disabled={pending} onClick={() => move(step.status)}>
            {step.label}
          </Button>
        ))}
        {canDelete ? (
          <ConfirmButton
            title="להעביר את הפנייה לסל המחזור?"
            description="אפשר לשחזר אותה מסל המחזור של הפניות במשך 30 יום. אחרי זה היא נמחקת לגמרי."
            confirmLabel="העברה לסל המחזור"
            action={() => deleteTicketAction(orgId, ticketId)}
          >
            מחיקה
          </ConfirmButton>
        ) : null}
      </div>
    </div>
  );
}

/** Owner (942) ב: a ticket in the recycle bin: restore it (who may bin it), or remove it for good (owners and admins). */
export function BinnedTicketButtons({ orgId, ticketId, canRestore, canPurge }: { orgId: string; ticketId: string; canRestore: boolean; canPurge: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function restore() {
    setError(null);
    startTransition(async () => {
      const result = await restoreTicketAction(orgId, ticketId);
      if (!result.ok) setError(result.message);
      else router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      <FormError message={error} />
      <div className="flex flex-wrap gap-2">
        {canRestore ? (
          <Button variant="primary" size="sm" disabled={pending} onClick={restore}>
            שחזור מסל המחזור
          </Button>
        ) : null}
        {canPurge ? (
          <ConfirmButton title="למחוק את הפנייה לצמיתות?" description="אי אפשר לשחזר פנייה שנמחקה לצמיתות." confirmLabel="מחיקה לצמיתות" action={() => purgeTicketAction(orgId, ticketId)}>
            מחיקה לצמיתות
          </ConfirmButton>
        ) : null}
      </div>
    </div>
  );
}
