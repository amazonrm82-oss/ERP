"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * CAP-13: a value shown once (the Google Ads webhook address and key), with a copy button. It lives only in this
 * component's state: leaving the page drops it, and nothing reads it again.
 */
export function ShownOnce({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  async function copy() {
    setFailed(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code dir="ltr" className="min-w-0 max-w-full break-all rounded-md border border-line bg-canvas px-2 py-1 text-sm">
          {value}
        </code>
        <Button variant="secondary" size="sm" onClick={copy} aria-label={`העתקה: ${label}`}>
          {copied ? "הועתק" : "העתקה"}
        </Button>
      </div>
      {failed ? <p className="text-sm text-danger">ההעתקה לא הצליחה. סמנו את הטקסט והעתיקו ידנית.</p> : null}
    </div>
  );
}
