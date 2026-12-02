"use client";

import { useRouter } from "next/navigation";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { revokeApiKeyAction } from "../actions";

export function RevokeApiKeyButton({ orgId, keyId, name }: { orgId: string; keyId: string; name: string }) {
  const router = useRouter();
  return (
    <ConfirmButton
      title={`לבטל את המפתח "${name}"?`}
      description="המפתח יפסיק לעבוד מיד, וביטול הוא סופי. מערכת שמשתמשת בו תצטרך מפתח חדש."
      confirmLabel="ביטול המפתח"
      action={revokeApiKeyAction.bind(null, orgId, keyId)}
      onDone={() => router.refresh()}
    >
      ביטול המפתח
    </ConfirmButton>
  );
}
