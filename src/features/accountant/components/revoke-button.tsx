"use client";

import { useRouter } from "next/navigation";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { revokeAccountantAction } from "../actions";

/** CHN-03: ends the accountant's access (or a waiting invitation) at once; final. */
export function RevokeAccountantButton({ orgId, grantId, pending = false }: { orgId: string; grantId: string; pending?: boolean }) {
  const router = useRouter();
  const label = pending ? "ביטול ההזמנה" : "ביטול הגישה";
  return (
    <ConfirmButton
      title={pending ? "לבטל את ההזמנה?" : "לבטל את הגישה של רואה החשבון?"}
      description="רואה החשבון יפסיק לראות את המסמכים, התשלומים והכרטסת של העסק מיד. אפשר להזמין אותו שוב אחר כך."
      confirmLabel={label}
      action={revokeAccountantAction.bind(null, orgId, grantId)}
      onDone={() => router.refresh()}
    >
      {label}
    </ConfirmButton>
  );
}
