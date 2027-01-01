"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";

import { deleteServiceCallAction, setServiceCallStatusAction } from "../call-actions";
import { SERVICE_CALL_STATUS_LABELS, type ServiceCallStatus } from "../model";

const NEXT: Record<ServiceCallStatus, ServiceCallStatus[]> = {
  open: ["scheduled", "on_the_way", "cancelled"],
  scheduled: ["on_the_way", "in_progress", "cancelled"],
  on_the_way: ["in_progress", "done"],
  in_progress: ["done"],
  done: ["in_progress"],
  cancelled: ["open"],
};

/** FSM-02: the quick status moves (the call's technician may use them too). */
export function ServiceCallStatusButtons({ orgId, callId, status }: { orgId: string; callId: string; status: ServiceCallStatus }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {NEXT[status].map((next) => (
          <Button
            key={next}
            variant={next === "cancelled" ? "secondary" : "primary"}
            size="sm"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                setError(null);
                const result = await setServiceCallStatusAction(orgId, callId, next);
                if (!result.ok) setError(result.message);
              })
            }
          >
            {SERVICE_CALL_STATUS_LABELS[next]}
          </Button>
        ))}
      </div>
      <FormError message={error} />
    </div>
  );
}

/** FSM-02: removes a call after a confirmation. */
export function ServiceCallDeleteButton({ orgId, callId }: { orgId: string; callId: string }) {
  return (
    <ConfirmButton title="למחוק את הקריאה?" description="הקריאה תימחק לגמרי, עם הפרטים שלה." confirmLabel="מחיקה" action={deleteServiceCallAction.bind(null, orgId, callId)}>
      מחיקת הקריאה
    </ConfirmButton>
  );
}
