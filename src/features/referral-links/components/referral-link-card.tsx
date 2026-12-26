"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createReferralLinkAction, revokeReferralLinkAction } from "../actions";
import type { ReferralSummary } from "../referral";

type FormOption = { id: string; name: string };

/**
 * RET-04: "bring a friend" on the contact card: the customer's personal link (one of the business's web forms with the
 * customer's code), copy, revoke, and how many leads and contacts came through it (those the reader sees).
 */
export function ReferralLinkCard({
  orgId,
  contactId,
  summary,
  url,
  formName,
  forms,
  canWrite,
}: {
  orgId: string;
  contactId: string;
  summary: ReferralSummary;
  url: string | null;
  formName: string | null;
  forms: FormOption[];
  canWrite: boolean;
}) {
  const [created, createAction] = useActionState<FormState, FormData>(createReferralLinkAction.bind(null, orgId, contactId), null);
  const [revoked, revokeAction] = useActionState<FormState, FormData>(
    revokeReferralLinkAction.bind(null, orgId, contactId, summary.linkId ?? ""),
    null,
  );
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  async function copy() {
    if (!url) return;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopyError("ההעתקה לא הצליחה. סמנו את הכתובת והעתיקו אותה ידנית.");
    }
  }

  const came = summary.leads + summary.contacts;
  return (
    <Card aria-labelledby="referral-card-title" className="print:hidden">
      <CardHeader id="referral-card-title" title="חבר מביא חבר" />
      <CardBody className="space-y-3">
        <p className="text-md text-ink-soft">
          {came === 0 ? "עוד לא הגיעו פניות דרך הקישורים של הלקוח הזה." : `הגיעו דרך הקישורים של הלקוח: ${summary.leads} לידים, ${summary.contacts} אנשי קשר.`}
        </p>
        {summary.linkId && url ? (
          <div className="space-y-2">
            <p className="text-sm text-ink-soft">{formName ? `הקישור לטופס "${formName}":` : "הטופס של הקישור כבר לא קיים."}</p>
            <p className="break-all rounded-md bg-canvas p-2 text-sm" dir="ltr">
              {url}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={copy}>
                {copied ? "הועתק" : "העתקת הקישור"}
              </Button>
              {canWrite ? (
                <form action={revokeAction}>
                  <SubmitButton variant="ghost" size="sm" pendingText="מבטלים…">
                    ביטול הקישור
                  </SubmitButton>
                </form>
              ) : null}
            </div>
            {copyError ? <p className="text-sm text-danger">{copyError}</p> : null}
          </div>
        ) : canWrite ? (
          forms.length === 0 ? (
            <p className="text-sm text-ink-soft">כדי ליצור קישור הפניה צריך טופס אתר פעיל בעסק.</p>
          ) : (
            <form action={createAction} className="flex flex-wrap items-end gap-3">
              <SelectField label="הטופס שהחבר ימלא" name="form_id" defaultValue={forms[0]?.id} className="min-w-48">
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </SelectField>
              <SubmitButton pendingText="יוצרים…">יצירת קישור הפניה</SubmitButton>
            </form>
          )
        ) : (
          <p className="text-sm text-ink-soft">ללקוח הזה אין קישור הפניה פעיל.</p>
        )}
        <FormError message={created && !created.ok ? created.message : revoked && !revoked.ok ? revoked.message : null} />
        <FormNotice message={created?.ok ? created.message : revoked?.ok ? revoked.message : null} />
        <p className="text-sm text-ink-soft">
          ליד שמגיע דרך הקישור מסומן, וכשהוא הופך לאיש קשר נוסף קשר &quot;הפניה&quot; בין שני הלקוחות.
        </p>
      </CardBody>
    </Card>
  );
}
