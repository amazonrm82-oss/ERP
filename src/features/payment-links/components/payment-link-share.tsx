"use client";

import { useState } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { documentWhatsappHref } from "@/features/document-links/share";
import { logWhatsappMessageAction } from "@/features/whatsapp/actions";

import { paymentLinkLogText, paymentLinkMessage } from "../share";

type Props = {
  orgId: string;
  url: string;
  // "₪1,000.00": what the link asks for
  amountText: string;
  businessName: string;
  recipient: { name: string | null; phoneE164: string | null; logOn: { kind: "contact" | "deal"; id: string } | null };
};

/**
 * LNK-06 (owner (417) א): a pending link's page sent by WhatsApp (wa.me; the message goes on the record's timeline with the
 * address replaced, WA-01's pattern) or copied. Email and SMS through the system are a follow-up.
 */
export function PaymentLinkShare({ orgId, url, amountText, businessName, recipient }: Props) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy() {
    setError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("ההעתקה לא הצליחה. פתחו את דף התשלום והעתיקו את הכתובת ידנית.");
    }
  }

  async function logWhatsapp() {
    if (!recipient.logOn) return;
    const result = await logWhatsappMessageAction(orgId, recipient.logOn, {
      text: paymentLinkLogText(url, amountText, businessName, recipient.name),
      templateId: null,
    });
    if (!result.ok) setError(result.message);
  }

  return (
    <>
      <a
        className={buttonClasses("ghost", "sm")}
        href={documentWhatsappHref(paymentLinkMessage(url, amountText, businessName, recipient.name), recipient.phoneE164)}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => void logWhatsapp()}
      >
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
    </>
  );
}
