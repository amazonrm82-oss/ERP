"use client";

import { useState } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { documentWhatsappHref } from "@/features/document-links/share";

import { cardPageMessage } from "../texts";

/**
 * SUB-07 / SUB-08: the provider's hosted card page goes to the customer by WhatsApp (wa.me, from the person's own phone) or
 * is copied. It is the provider's page, never a page of ours; nothing here takes a card detail.
 */
export function CardPageShare({ url, phoneE164 }: { url: string; phoneE164: string | null }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy() {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("ההעתקה לא הצליחה. העתיקו את הכתובת ידנית.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <a className={buttonClasses("ghost", "sm")} href={documentWhatsappHref(cardPageMessage(url), phoneE164)} target="_blank" rel="noopener noreferrer">
        שליחה ב-WhatsApp
        <span className="sr-only"> (נפתח בחלון חדש)</span>
      </a>
      <Button size="sm" variant="ghost" onClick={() => void copy()}>
        {copied ? "הועתק" : "העתקת קישור"}
      </Button>
      {error ? (
        <p role="alert" className="basis-full text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
