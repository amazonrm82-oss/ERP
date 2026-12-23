"use client";

import { useState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { resendAccountantInviteEmailAction } from "../actions";

/** CHN-03 (owner (829) ב): the owner sends the accountant's invitation email again. */
export function ResendAccountantEmailButton({ orgId, grantId, sent }: { orgId: string; grantId: string; sent: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-1">
      <ConfirmButton
        variant="secondary"
        title={sent ? "לשלוח שוב את מייל ההזמנה?" : "לשלוח את מייל ההזמנה?"}
        description="רואה החשבון יקבל מייל עם קישור לאזור רואה החשבון. ההזמנה עצמה לא משתנה."
        confirmLabel="שליחה"
        action={async () => {
          const result = await resendAccountantInviteEmailAction(orgId, grantId);
          if (result.ok) setMessage(result.message ?? null);
          return result;
        }}
      >
        {sent ? "שליחה חוזרת" : "שליחה במייל"}
      </ConfirmButton>
      {message ? (
        <span role="status" className="max-w-56 text-end text-sm text-success">
          {message}
        </span>
      ) : null}
    </span>
  );
}
