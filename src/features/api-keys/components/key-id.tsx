"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * API-04 (owner (650) א): a key's id is not a secret. A webhook a change made with this key caused carries it in
 * data.api_key_id, so the list shows it, selectable and with a copy button.
 */
export function ApiKeyId({ id }: { id: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-soft">
      <span>מזהה המפתח:</span>
      <span dir="ltr" className="font-mono break-all select-all">
        {id}
      </span>
      <Button size="sm" variant="ghost" onClick={() => void copy()}>
        {state === "copied" ? "הועתק" : state === "failed" ? "ההעתקה לא הצליחה" : "העתקה"}
      </Button>
    </p>
  );
}
