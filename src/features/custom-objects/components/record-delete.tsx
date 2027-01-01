"use client";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { deleteCustomObjectRecordAction } from "../actions";

/** FLD-13: removes a record for good (no recycle bin for custom objects). */
export function CustomObjectRecordDelete({ orgId, typeId, recordId, singular }: { orgId: string; typeId: string; recordId: string; singular: string }) {
  return (
    <ConfirmButton
      title={`למחוק את ה${singular}?`}
      description="הרשומה תימחק לצמיתות, בלי סל מחזור."
      confirmLabel="מחיקה"
      action={() => deleteCustomObjectRecordAction(orgId, typeId, recordId)}
    >
      מחיקה
    </ConfirmButton>
  );
}
