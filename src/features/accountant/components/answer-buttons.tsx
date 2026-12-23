"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";

import { answerAccountantInvitationAction } from "../actions";

/** CHN-03: the accountant accepts (with an aal2 session) or declines an invitation addressed to their sign-in email. */
export function AnswerInvitationButtons({ grantId }: { grantId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function answer(accept: boolean) {
    setError(null);
    startTransition(async () => {
      const result = await answerAccountantInvitationAction(grantId, accept);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => answer(true)} disabled={pending}>
          אישור
        </Button>
        <Button size="sm" variant="ghost" onClick={() => answer(false)} disabled={pending}>
          דחייה
        </Button>
      </div>
      <FormError message={error} />
    </div>
  );
}
