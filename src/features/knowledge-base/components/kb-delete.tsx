"use client";

import { ConfirmButton } from "@/components/ui/confirm-button";

import { deleteKbArticleAction } from "../actions";

export function KbDeleteButton({ orgId, articleId }: { orgId: string; articleId: string }) {
  return (
    <ConfirmButton title="למחוק את המאמר?" confirmLabel="מחיקה" action={() => deleteKbArticleAction(orgId, articleId)}>
      מחיקה
    </ConfirmButton>
  );
}
