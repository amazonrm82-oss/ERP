"use client";

import { ActionButton } from "@/components/action-button";

import { deleteCustomRoleAction } from "../actions";

export function DeleteRoleButton({ orgId, roleId, name }: { orgId: string; roleId: string; name: string }) {
  return (
    <ActionButton
      action={deleteCustomRoleAction.bind(null, orgId, roleId)}
      pendingText="מוחקים…"
      variant="ghost"
      srLabel={name}
      confirm={`למחוק את התפקיד "${name}"?`}
    >
      מחיקה
    </ActionButton>
  );
}
