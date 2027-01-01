"use client";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { deleteAssetAction } from "../asset-actions";

/** FSM-01: removes an asset after a confirmation. */
export function AssetDeleteButton({ orgId, assetId }: { orgId: string; assetId: string }) {
  return (
    <ConfirmButton title="למחוק את הנכס?" description="הנכס יימחק לגמרי, עם הפרטים שלו." confirmLabel="מחיקה" action={deleteAssetAction.bind(null, orgId, assetId)}>
      מחיקת הנכס
    </ConfirmButton>
  );
}
