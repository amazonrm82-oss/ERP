"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { Input, Label } from "@/components/ui/field";

import { createPortalLinkAction, revokePortalLinkAction, type PortalCustomer } from "../link-actions";
import { portalMailtoHref, portalWhatsappHref } from "../share";

type Props = {
  orgId: string;
  customer: PortalCustomer;
  active: boolean;
  // a link is on but does not open now (the plan lost the key, the customer is in the recycle bin): it can still be turned off
  exists: boolean;
  feature: boolean;
  createdText: string;
  businessName: string;
  recipient: { name: string | null; phoneE164: string | null; email: string | null };
};

/**
 * PTL-02..PTL-04: the customer's portal link. Shown once, right after it is made (only its hash is kept): copy it or send it
 * then. After that a new link replaces it (the old one stops working, with the links it opened), or it is turned off.
 */
export function PortalLinkPanel({ orgId, customer, active, exists, feature, createdText, businessName, recipient }: Props) {
  const router = useRouter();
  const inputId = useId();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function create() {
    setError(null);
    setCopied(false);
    const result = await createPortalLinkAction(orgId, customer);
    if (!result.ok) return result;
    setUrl(result.data?.url ?? null);
    return { ok: true as const };
  }

  async function createFirst() {
    setBusy(true);
    const result = await create();
    setBusy(false);
    if (!result.ok) setError(result.message);
  }

  async function copy(text: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError("ההעתקה לא הצליחה. סמנו את הקישור והעתיקו ידנית.");
    }
  }

  const revoke = (
    <ConfirmButton
      size="sm"
      title="לבטל את הקישור?"
      description="הלקוח לא יוכל לפתוח את האזור האישי, וגם הקישורים שנפתחו ממנו יפסיקו לעבוד."
      confirmLabel="ביטול הקישור"
      action={revokePortalLinkAction.bind(null, orgId, customer)}
      onDone={() => router.refresh()}
    >
      ביטול הקישור
    </ConfirmButton>
  );

  return (
    <div className="space-y-3">
      {url ? (
        <div className="space-y-3">
          <Label htmlFor={inputId}>הקישור לאזור האישי</Label>
          <Input id={inputId} dir="ltr" readOnly value={url} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
          <p className="text-sm text-ink-soft">הקישור מוצג רק עכשיו. שלחו אותו ללקוח: מי שיש לו את הקישור רואה את מה שמחכה ללקוח.</p>
          <div className="flex flex-wrap gap-2">
            <a className={buttonClasses("secondary", "sm")} href={portalWhatsappHref(url, businessName, recipient.name, recipient.phoneE164)} target="_blank" rel="noopener noreferrer">
              שליחה ב-WhatsApp
              <span className="sr-only"> (נפתח בחלון חדש)</span>
            </a>
            <a className={buttonClasses("secondary", "sm")} href={portalMailtoHref(url, businessName, recipient.name, recipient.email)}>
              שליחה באימייל
            </a>
            <Button size="sm" variant="secondary" onClick={() => void copy(url)}>
              {copied ? "הועתק" : "העתקת הקישור"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setUrl(null);
                router.refresh();
              }}
            >
              סיום
            </Button>
          </div>
        </div>
      ) : active ? (
        <div className="space-y-3">
          <p className="text-sm">יש ללקוח קישור פעיל לאזור אישי{createdText ? ` מאז ${createdText}` : ""}. הלקוח רואה בו הצעות מחיר, מסמכים, מסמכים לחתימה ותשלומים שמחכים לו.</p>
          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              variant="secondary"
              size="sm"
              title="ליצור קישור חדש?"
              description="הקישור הקודם יפסיק לעבוד מיד, וגם הקישורים שנפתחו ממנו."
              confirmLabel="יצירת קישור חדש"
              action={create}
            >
              קישור חדש
            </ConfirmButton>
            {revoke}
          </div>
        </div>
      ) : exists ? (
        <div className="space-y-3">
          <p className="text-sm">ללקוח יש קישור לאזור אישי, אבל הוא לא נפתח כרגע{feature ? "" : " (האזור האישי לא כלול בחבילה)"}.</p>
          <div className="flex flex-wrap gap-2">{revoke}</div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">קישור אחד שהלקוח פותח בלי להירשם, ורואה בו את הצעות המחיר הפתוחות, המסמכים, המסמכים לחתימה והתשלומים שמחכים לו.</p>
          <Button size="sm" variant="secondary" onClick={() => void createFirst()} loading={busy}>
            יצירת קישור לאזור אישי
          </Button>
        </div>
      )}
      <FormError message={error} />
    </div>
  );
}
